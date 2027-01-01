/**
 * Portfolio-level deterministic event-driven replay (V3 P0 §6).
 *
 * Events are processed in strict timestamp order with explicit priority and
 * lexicographic tie-breaking. Every approval uses the same `evaluateApproval`
 * gates as the live-readiness pipeline, with history filtered to the simulated
 * decision timestamp (no look-ahead, no future funding or regime leakage).
 */
import { newTrade, stepTradeWithOrdering, type PriceBar, type TradePlan, type TradeState } from "@/lib/engine/trade";
import { evaluateApproval, type ApprovalInput } from "./approval";
import { markToMarket, type KillSwitchStore, MemoryKillSwitchStore, type OpenMarkPosition } from "./portfolioRisk";
import { settlementTimes, FUNDING_SCHEDULES } from "./fundingV3";
import type { VenuePin } from "./types";

export type ReplayEventType =
  | "MARKET_OBSERVATION" | "CANDLE_CLOSE" | "ORDER_SUBMISSION" | "ORDER_ACCEPTANCE"
  | "PARTIAL_FILL" | "FULL_FILL" | "STOP_TRIGGER" | "TARGET_FILL"
  | "FUNDING_SETTLEMENT" | "POSITION_UPDATE" | "RISK_LIMIT_BREACH"
  | "KILL_SWITCH_ACTIVATION" | "POSITION_CLOSE";

export const EVENT_PRIORITY: Record<ReplayEventType, number> = {
  MARKET_OBSERVATION: 10,
  FUNDING_SETTLEMENT: 20,
  CANDLE_CLOSE: 30,
  ORDER_SUBMISSION: 40,
  ORDER_ACCEPTANCE: 50,
  PARTIAL_FILL: 60,
  FULL_FILL: 65,
  TARGET_FILL: 70,
  STOP_TRIGGER: 75,
  POSITION_UPDATE: 80,
  POSITION_CLOSE: 85,
  RISK_LIMIT_BREACH: 90,
  KILL_SWITCH_ACTIVATION: 95,
};

export type ReplayEvent = {
  timestampMs: number;
  type: ReplayEventType;
  tieKey: string;
  seq?: number;
  symbol?: string;
  venue?: string;
  detail?: string;
  payload?: unknown;
};

/** Deterministic chronological ordering with stable tie-breaking. */
export function sortEvents(events: readonly ReplayEvent[]): ReplayEvent[] {
  return events
    .map((e, index) => ({ ...e, seq: index }))
    .sort((a, b) =>
      a.timestampMs - b.timestampMs
      || EVENT_PRIORITY[a.type] - EVENT_PRIORITY[b.type]
      || (a.tieKey ?? "").localeCompare(b.tieKey ?? "")
      || a.seq! - b.seq!);
}

export type ReplayBar = PriceBar & { openTimeMs: number; closeTimeMs: number };

export type ReplayCandidate = {
  id: string;
  atMs: number;
  timeframe: string;
  pin: VenuePin;
  approval: Omit<ApprovalInput, "atMs" | "risk" | "funding"> & {
    funding: Omit<ApprovalInput["funding"], "expectedExitMs">;
  };
  /** Exact plan used to simulate entry/exits after approval. */
  plan: TradePlan;
  quantity: number;
  /** Closed bars strictly after `atMs`, in chronological order. */
  forwardBars: readonly ReplayBar[];
  /** Expected holding duration for funding projection (not max hold). */
  expectedHoldingMs?: number;
  /** Cost percentage applied to the simulated closed trade. */
  costPct: number;
  regime: string;
};

export type ReplayLedgerRow = {
  id: string;
  symbol: string;
  venue: string;
  timeframe: string;
  direction: string;
  regime: string;
  signalMs: number;
  entryMs: number | null;
  exitMs: number | null;
  entry: number | null;
  exit: number | null;
  status: string;
  tpHit: number;
  r: number;
  netPnl: number;
  fees: number;
  slippage: number;
  funding: number;
  ambiguous: boolean;
};

export type ReplayReport = {
  runConfig: {
    equity: number;
    mode: string;
    minBlendedNetRR: number;
    datasetId: string;
    generatedAtMs: number;
  };
  events: ReplayEvent[];
  ledger: ReplayLedgerRow[];
  vetoes: Array<{ id: string; atMs: number; gate: string; reason: string }>;
  equityCurve: Array<{ timestampMs: number; equity: number; drawdownPct: number }>;
  metrics: {
    trades: number;
    approved: number;
    rejected: number;
    wins: number;
    losses: number;
    netR: number;
    netPnlCash: number;
    profitFactor: number | null;
    maxDrawdownPct: number;
    fees: number;
    slippage: number;
    funding: number;
    byRegime: Record<string, { trades: number; netR: number; netPnl: number }>;
    byPair: Record<string, { trades: number; netR: number; netPnl: number }>;
    byVenue: Record<string, { trades: number; netR: number; netPnl: number }>;
    byTimeframe: Record<string, { trades: number; netR: number; netPnl: number }>;
    byDirection: Record<string, { trades: number; netR: number; netPnl: number }>;
  };
};

export type PortfolioReplayInput = {
  candidates: readonly ReplayCandidate[];
  datasetId: string;
  initialEquity: number;
  mode: "PRODUCTION" | "RESEARCH";
  minBlendedNetRR: number;
  /** Per-trade risk as a percent of initial equity; default 0.5%. */
  riskPerTradePct?: number;
  killSwitchStore?: KillSwitchStore;
  /** End of the replay window for daily mark-to-market snapshots. */
  endMs: number;
  nowMs?: number;
};

function bucket<T extends { trades: number; netR: number; netPnl: number }>(
  map: Record<string, T>, key: string, netR: number, netPnl: number,
): void {
  const prev = map[key] ?? { trades: 0, netR: 0, netPnl: 0 } as T;
  map[key] = { ...prev, trades: prev.trades + 1, netR: prev.netR + netR, netPnl: prev.netPnl + netPnl };
}

/** Run a full portfolio-level replay. */
export async function runPortfolioReplay(input: PortfolioReplayInput): Promise<ReplayReport> {
  const store = input.killSwitchStore ?? new MemoryKillSwitchStore();
  const events: ReplayEvent[] = [];
  const ledger: ReplayLedgerRow[] = [];
  const vetoes: ReplayReport["vetoes"] = [];
  const positions: OpenMarkPosition[] = [];
  const reservations: ApprovalInput["risk"]["reservations"] = [];
  let cash = input.initialEquity;
  let dayStartEquity = input.initialEquity;
  let realisedDayPnl = 0;
  let peak = input.initialEquity;
  let maxDrawdownPct = 0;
  const equityCurve: ReplayReport["equityCurve"] = [];

  const sortedCandidates = [...input.candidates].sort((a, b) => a.atMs - b.atMs || a.id.localeCompare(b.id));
  const riskPct = input.riskPerTradePct ?? 0.5;
  const riskCashPerTrade = (input.initialEquity * riskPct) / 100;
  for (const cand of sortedCandidates) {
    const riskPerUnit = Math.abs(cand.plan.entry - cand.plan.stop);
    const sizedQuantity = riskPerUnit > 0 ? riskCashPerTrade / riskPerUnit : 0;
    const sizedNotional = cand.plan.entry * sizedQuantity;
    // Only history available at cand.atMs is passed into the approval gates.
    const approvalInput: ApprovalInput = {
      ...cand.approval,
      blended: { ...cand.approval.blended, quantity: sizedQuantity },
      atMs: cand.atMs,
      funding: { ...cand.approval.funding, expectedExitMs: cand.atMs + (cand.expectedHoldingMs ?? 4 * 3_600_000) },
      risk: {
        config: {
          equity: cash,
          maxConcurrent: 4, maxTotalRiskPct: 2, maxSameSide: 2, costPerTradePct: cand.costPct,
          dailyLoss: { dailyLossLimitPct: 2 },
        },
        candidate: {
          id: cand.id, symbol: cand.pin.symbol, direction: cand.plan.direction,
          riskCash: riskCashPerTrade,
          notional: sizedNotional, kind: "RESERVATION", pin: cand.pin,
        },
        positions,
        reservations,
        markInput: { dayStartEquity, realisedPnlUtcDay: realisedDayPnl, positions },
        killSwitchStore: store,
      },
    };
    events.push({ timestampMs: cand.atMs, type: "ORDER_SUBMISSION", tieKey: cand.id, symbol: cand.pin.symbol, venue: cand.pin.exchange });
    const result = await evaluateApproval(approvalInput);
    if (!result.approved) {
      for (const v of result.vetoes) vetoes.push({ id: cand.id, atMs: cand.atMs, gate: v.gate, reason: v.reason });
      events.push({ timestampMs: cand.atMs, type: "RISK_LIMIT_BREACH", tieKey: cand.id, symbol: cand.pin.symbol, venue: cand.pin.exchange, detail: result.vetoes.map((v) => `${v.gate}: ${v.reason}`).join("; ") });
      if (result.killSwitchActive) events.push({ timestampMs: cand.atMs, type: "KILL_SWITCH_ACTIVATION", tieKey: cand.id, detail: "Daily loss kill switch blocked entry" });
      continue;
    }
    events.push({ timestampMs: cand.atMs, type: "ORDER_ACCEPTANCE", tieKey: cand.id, symbol: cand.pin.symbol, venue: cand.pin.exchange });
    reservations.push(approvalInput.risk.candidate);

    // Deterministic forward simulation with conservative STOP_FIRST ordering.
    let st: TradeState = { ...newTrade(), costPct: cand.costPct, fundingPct: result.funding.costPct };
    const costFor = () => cand.costPct;
    for (const b of cand.forwardBars) {
      events.push({ timestampMs: b.openTimeMs, type: "MARKET_OBSERVATION", tieKey: `${cand.id}:${b.openTimeMs}`, symbol: cand.pin.symbol, venue: cand.pin.exchange });
      if (st.phase !== "CLOSED") {
        st = stepTradeWithOrdering(cand.plan, st, b, costFor, "STOP_FIRST");
        if (st.phase === "OPEN" && st.filledMs === b.openMs) {
          events.push({ timestampMs: b.openMs, type: "FULL_FILL", tieKey: cand.id, symbol: cand.pin.symbol, venue: cand.pin.exchange, detail: `fill ${st.fill}` });
        }
        if (st.tpHit > 0 && st.status === "TP1_HIT") {
          events.push({ timestampMs: b.closeMs, type: "TARGET_FILL", tieKey: `${cand.id}:tp1`, detail: "TP1" });
        }
        if (st.status === "STOP_LOSS_HIT") {
          events.push({ timestampMs: b.closeMs, type: "STOP_TRIGGER", tieKey: cand.id, detail: `stop ${st.exit}` });
        }
        if (st.phase === "CLOSED") {
          events.push({ timestampMs: st.closedMs ?? b.closeMs, type: "POSITION_CLOSE", tieKey: cand.id, detail: st.status });
        }
      }
      events.push({ timestampMs: b.closeTimeMs, type: "CANDLE_CLOSE", tieKey: `${cand.id}:${b.closeTimeMs}`, symbol: cand.pin.symbol, venue: cand.pin.exchange });
    }
    reservations.splice(reservations.findIndex((r) => r.id === cand.id), 1);
    const entry = st.fill;
    const exit = st.exit;
    const netR = st.r ?? 0;
    const notional = entry !== null ? entry * sizedQuantity : 0;
    const fundingCash = notional * ((st.fundingPct ?? result.funding.costPct) / 100);
    const feesCash = notional * ((result.entryExecution.fee.ratePct + result.exitExecution.fee.ratePct) / 100);
    const slippageCash = notional * ((result.entryExecution.slippagePct + result.exitExecution.slippagePct) / 100);
    const netPnl = netR * Math.abs(cand.plan.entry - cand.plan.stop) * sizedQuantity;
    if (entry !== null && exit !== null) {
      cash += netPnl;
      const dayUtc = Math.floor((st.closedMs ?? cand.atMs) / 86_400_000) * 86_400_000;
      events.push({ timestampMs: dayUtc, type: "POSITION_UPDATE", tieKey: `equity:${cand.id}`, detail: `cash ${cash.toFixed(2)}` });
    }
    ledger.push({
      id: cand.id, symbol: cand.pin.symbol, venue: cand.pin.exchange,
      timeframe: cand.timeframe, direction: cand.plan.direction, regime: cand.regime,
      signalMs: cand.atMs, entryMs: st.filledMs, exitMs: st.closedMs,
      entry, exit, status: st.status, tpHit: st.tpHit, r: netR, netPnl,
      fees: feesCash, slippage: slippageCash, funding: fundingCash, ambiguous: st.ambiguous,
    });
  }

  // Funding settlement events are derived from venue schedules inside the window.
  const venues = [...new Set(sortedCandidates.map((c) => c.pin.exchange))];
  for (const venue of venues) {
    const schedule = FUNDING_SCHEDULES[venue.toUpperCase()];
    if (!schedule) continue;
    for (const at of settlementTimes(schedule, sortedCandidates[0]?.atMs ?? 0, input.endMs)) {
      events.push({ timestampMs: at, type: "FUNDING_SETTLEMENT", tieKey: venue, venue, detail: "Scheduled settlement" });
    }
  }
  const orderedEvents = sortEvents(events);

  // Daily mark-to-market equity curve.
  const dayStart = sortedCandidates.length
    ? Math.floor(sortedCandidates[0].atMs / 86_400_000) * 86_400_000
    : Math.floor(input.endMs / 86_400_000) * 86_400_000;
  for (let day = dayStart; day <= input.endMs; day += 86_400_000) {
    const mtm = markToMarket({
      dayStartEquity, realisedPnlUtcDay: realisedDayPnl, positions,
    }, day);
    peak = Math.max(peak, mtm.equity);
    maxDrawdownPct = Math.max(maxDrawdownPct, peak > 0 ? ((peak - mtm.equity) / peak) * 100 : 0);
    equityCurve.push({
      timestampMs: day,
      equity: Number(mtm.equity.toFixed(4)),
      drawdownPct: Number((peak > 0 ? ((peak - mtm.equity) / peak) * 100 : 0).toFixed(4)),
    });
    dayStartEquity = mtm.equity;
    realisedDayPnl = 0;
  }

  const wins = ledger.filter((r) => r.r > 0).length;
  const losses = ledger.filter((r) => r.r < 0).length;
  const grossProfit = ledger.filter((r) => r.r > 0).reduce((a, r) => a + r.r, 0);
  const grossLoss = ledger.filter((r) => r.r < 0).reduce((a, r) => a - r.r, 0);
  const byRegime: ReplayReport["metrics"]["byRegime"] = {};
  const byPair: ReplayReport["metrics"]["byPair"] = {};
  const byVenue: ReplayReport["metrics"]["byVenue"] = {};
  const byTimeframe: ReplayReport["metrics"]["byTimeframe"] = {};
  const byDirection: ReplayReport["metrics"]["byDirection"] = {};
  for (const r of ledger) {
    bucket(byRegime, r.regime, r.r, r.netPnl);
    bucket(byPair, `${r.venue}:${r.symbol}`, r.r, r.netPnl);
    bucket(byVenue, r.venue, r.r, r.netPnl);
    bucket(byTimeframe, r.timeframe, r.r, r.netPnl);
    bucket(byDirection, r.direction, r.r, r.netPnl);
  }
  return {
    runConfig: {
      equity: input.initialEquity, mode: input.mode,
      minBlendedNetRR: input.minBlendedNetRR, datasetId: input.datasetId,
      generatedAtMs: input.nowMs ?? Date.now(),
    },
    events: orderedEvents,
    ledger,
    vetoes,
    equityCurve,
    metrics: {
      trades: ledger.length,
      approved: sortedCandidates.length - new Set(vetoes.map((v) => v.id)).size,
      rejected: new Set(vetoes.map((v) => v.id)).size,
      wins, losses,
      netR: Number(ledger.reduce((a, r) => a + r.r, 0).toFixed(6)),
      netPnlCash: Number(ledger.reduce((a, r) => a + r.netPnl, 0).toFixed(4)),
      profitFactor: grossLoss > 0 ? Number((grossProfit / grossLoss).toFixed(4)) : null,
      maxDrawdownPct: Number(maxDrawdownPct.toFixed(4)),
      fees: Number(ledger.reduce((a, r) => a + r.fees, 0).toFixed(4)),
      slippage: Number(ledger.reduce((a, r) => a + r.slippage, 0).toFixed(4)),
      funding: Number(ledger.reduce((a, r) => a + r.funding, 0).toFixed(4)),
      byRegime, byPair, byVenue, byTimeframe, byDirection,
    },
  };
}
