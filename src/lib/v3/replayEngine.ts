/**
 * Portfolio-level deterministic event-driven replay (V3 P0 §6).
 *
 * Events are processed in strict timestamp order with explicit priority and
 * lexicographic tie-breaking. Every approval uses the same `evaluateApproval`
 * gates as the live-readiness pipeline, with history filtered to the simulated
 * decision timestamp (no look-ahead, no future funding or regime leakage).
 */
import { newTrade, stepTradeWithOrdering, type PriceBar, type TradePlan, type TradeState } from "@/lib/engine/trade";
import { DEFAULT_SETTINGS } from "@/lib/config";
import { evaluateApproval, type ApprovalInput, type ApprovalStatus } from "./approval";
import { markToMarket, type KillSwitchStore, MemoryKillSwitchStore, type OpenMarkPosition } from "./portfolioRisk";
import { buildCanonicalRiskInput, riskPolicyFromSettings, type RiskHistory, type RiskPolicy } from "./riskInput";
import { buildProductionApprovalInput, type ProductionApprovalFacts } from "./productionApproval";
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
  approval?: Omit<ApprovalInput, "atMs" | "risk" | "funding"> & {
    funding: Omit<ApprovalInput["funding"], "expectedExitMs">;
  };
  /** Feed the same observation envelope through the production adapter before replay. */
  observations?: ProductionApprovalFacts;
  /** Exact plan used to simulate entry/exits after approval. */
  plan: TradePlan;
  /** Recorded executable quantity, if supplied; otherwise use the replay sizing policy. */
  quantity?: number;
  riskHistory?: RiskHistory;
  riskPolicy?: RiskPolicy;
  /** Closed bars after `atMs`, in chronological order. */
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
  decisions: Array<{ id: string; atMs: number; status: ApprovalStatus; /** Absent when the engine could not run. */ score?: number; missingInputs: string[] }>;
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
  const decisions: ReplayReport["decisions"] = [];
  const positions = new Map<string, OpenMarkPosition>();
  const reservations = new Map<string, ApprovalInput["risk"]["candidate"]>();
  const changes: Array<{ at: number; apply: () => void }> = [];
  const dayMs = 86_400_000;
  let cash = input.initialEquity;
  let dayStartEquity = input.initialEquity;
  let realisedDayPnl = 0;
  let day = -Infinity;
  const setDay = (at: number) => {
    const next = Math.floor(at / dayMs);
    if (next > day) { day = next; dayStartEquity = cash; realisedDayPnl = 0; }
  };
  const advance = (at: number) => {
    changes.sort((a, b) => a.at - b.at);
    while (changes.length && changes[0].at <= at) {
      const change = changes.shift()!;
      setDay(change.at);
      change.apply();
    }
    setDay(at);
  };
  let peak = input.initialEquity;
  let maxDrawdownPct = 0;
  const equityCurve: ReplayReport["equityCurve"] = [];

  const sortedCandidates = [...input.candidates].filter((c) => c.atMs <= input.endMs).sort((a, b) => a.atMs - b.atMs || a.id.localeCompare(b.id));
  let nextEquitySample = Math.floor((sortedCandidates[0]?.atMs ?? input.endMs) / dayMs) * dayMs;
  const sample = (at: number) => {
    advance(at);
    const { equity } = markToMarket({ dayStartEquity, realisedPnlUtcDay: realisedDayPnl, positions: [...positions.values()] }, at);
    peak = Math.max(peak, equity);
    const drawdownPct = peak > 0 ? (peak - equity) * 100 / peak : 0;
    maxDrawdownPct = Math.max(maxDrawdownPct, drawdownPct);
    equityCurve.push({ timestampMs: at, equity: Number(equity.toFixed(4)), drawdownPct: Number(drawdownPct.toFixed(4)) });
  };
  const sampleThrough = (at: number) => {
    while (nextEquitySample <= at) { sample(nextEquitySample); nextEquitySample += dayMs; }
  };
  const riskPct = input.riskPerTradePct ?? 0.5;
  for (const cand of sortedCandidates) {
    sampleThrough(cand.atMs);
    advance(cand.atMs);
    const obs = cand.observations;
    const validEnvelope = !obs || (obs.atMs === cand.atMs && obs.leg.closeTimeMs <= cand.atMs && obs.symbol === cand.pin.symbol &&
      obs.exchange === cand.pin.exchange && obs.timeframe === cand.timeframe && obs.rec.direction === cand.plan.direction &&
      obs.rec.entryPrice === cand.plan.entry && obs.rec.stopLoss === cand.plan.stop &&
      obs.rec.tp1 === cand.plan.tp[0] && obs.rec.tp2 === cand.plan.tp[1] && obs.rec.tp3 === cand.plan.tp[2]);
    if (!validEnvelope || (!cand.approval && !obs)) {
      const reason = "Missing or mismatched replay observation envelope";
      decisions.push({ id: cand.id, atMs: cand.atMs, status: "UNKNOWN", missingInputs: [reason] });
      vetoes.push({ id: cand.id, atMs: cand.atMs, gate: "PIPELINE", reason });
      continue;
    }
    const riskPerUnit = Math.abs(cand.plan.entry - cand.plan.stop);
    const sizedQuantity = cand.quantity ?? obs?.quantity ?? (riskPerUnit > 0 ? (cash * riskPct) / (100 * riskPerUnit) : 0);
    const sizedNotional = obs?.notional ?? cand.plan.entry * sizedQuantity;
    const mapped = obs && buildProductionApprovalInput({ ...obs, pin: cand.pin, quantity: sizedQuantity, notional: sizedNotional,
      // Recorded provider data can be scored in replay, never in the live loader.
      mode: obs.venueEvidence?.origin === "RECORDED_PROVIDER" ? "RESEARCH" : input.mode,
    });
    const supplied = mapped || cand.approval!;
    const riskHistory = cand.riskHistory ?? (obs && { asOfMs: obs.riskHistoryAsOfMs ?? obs.atMs, series: obs.series, factors: obs.factors });
    // Only history available at cand.atMs is passed into the approval gates.
    const approvalInput: ApprovalInput = {
      ...supplied,
      pin: cand.pin,
      mode: input.mode,
      timeframe: cand.timeframe,
      entryLeg: { ...supplied.entryLeg, atMs: cand.atMs, notionalUsd: sizedNotional },
      exitLeg: { ...supplied.exitLeg, atMs: cand.atMs, notionalUsd: sizedNotional },
      blended: { ...supplied.blended, quantity: sizedQuantity },
      atMs: cand.atMs,
      funding: { ...supplied.funding, expectedExitMs: cand.expectedHoldingMs !== undefined ? cand.atMs + cand.expectedHoldingMs : (mapped ? mapped.funding.expectedExitMs : cand.atMs + 4 * 3_600_000) },
      risk: buildCanonicalRiskInput({
        atMs: cand.atMs,
        policy: cand.riskPolicy ?? (mapped ? mapped.risk.config : riskPolicyFromSettings(DEFAULT_SETTINGS, cand.costPct)),
        account: { equity: cash, dayStartEquity, dayPnl: realisedDayPnl },
        candidate: {
          id: cand.id, symbol: cand.pin.symbol, direction: cand.plan.direction,
          entry: cand.plan.entry, stop: cand.plan.stop, quantity: sizedQuantity, notional: sizedNotional, kind: "RESERVATION", pin: cand.pin,
        },
        positions: [...positions.values()],
        reservations: [...reservations.values()],
        killSwitchStore: store,
        history: riskHistory,
      }),
    };
    events.push({ timestampMs: cand.atMs, type: "ORDER_SUBMISSION", tieKey: cand.id, symbol: cand.pin.symbol, venue: cand.pin.exchange });
    const result = await evaluateApproval(approvalInput);
    decisions.push({ id: cand.id, atMs: cand.atMs, status: result.status, score: result.score.score, missingInputs: result.missingInputs });
    if (!result.approved) {
      for (const v of result.vetoes) vetoes.push({ id: cand.id, atMs: cand.atMs, gate: v.gate, reason: v.reason });
      events.push({ timestampMs: cand.atMs, type: "RISK_LIMIT_BREACH", tieKey: cand.id, symbol: cand.pin.symbol, venue: cand.pin.exchange, detail: result.vetoes.map((v) => `${v.gate}: ${v.reason}`).join("; ") });
      if (result.killSwitchActive) events.push({ timestampMs: cand.atMs, type: "KILL_SWITCH_ACTIVATION", tieKey: cand.id, detail: "Daily loss kill switch blocked entry" });
      continue;
    }
    events.push({ timestampMs: cand.atMs, type: "ORDER_ACCEPTANCE", tieKey: cand.id, symbol: cand.pin.symbol, venue: cand.pin.exchange });
    reservations.set(cand.id, approvalInput.risk.candidate);

    // Compute the single-trade timeline, but expose fills, marks and cash to the
    // portfolio only after the corresponding bar was available to replay.
    let st: TradeState = { ...newTrade(), costPct: cand.costPct, fundingPct: result.funding.costPct };
    const costFor = () => cand.costPct;
    let settlementAt = cand.atMs;
    const bars = cand.forwardBars.map((b) => ({ ...b, openMs: b.openMs ?? b.openTimeMs, closeMs: b.closeMs ?? b.closeTimeMs }))
      .filter((b) => b.openMs >= cand.atMs && b.closeMs > b.openMs && b.closeMs <= input.endMs)
      .sort((a, b) => a.closeMs - b.closeMs);
    for (const b of bars) {
      events.push({ timestampMs: b.openMs, type: "MARKET_OBSERVATION", tieKey: `${cand.id}:${b.openMs}`, symbol: cand.pin.symbol, venue: cand.pin.exchange });
      if (st.phase !== "CLOSED") {
        st = stepTradeWithOrdering(cand.plan, st, b, costFor, "STOP_FIRST");
        const observed = st;
        changes.push({ at: b.closeMs, apply: () => {
          if (observed.phase !== "PENDING") reservations.delete(cand.id);
          if (observed.phase === "OPEN" && observed.fill !== null) {
            // Reserve the entire original position until settlement; conservative
            // while replay does not carry separately settled partial-exit cash.
            positions.set(cand.id, {
              id: cand.id, symbol: cand.pin.symbol, direction: cand.plan.direction,
              entryPrice: observed.fill, markPrice: b.close, quantity: sizedQuantity,
              riskCash: approvalInput.risk.candidate.riskCash,
            });
          } else positions.delete(cand.id);
        } });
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
      events.push({ timestampMs: b.closeMs, type: "CANDLE_CLOSE", tieKey: `${cand.id}:${b.closeMs}`, symbol: cand.pin.symbol, venue: cand.pin.exchange });
      if (st.phase === "CLOSED") { settlementAt = b.closeMs; break; }
    }
    changes.push({ at: Math.max(cand.atMs, cand.plan.entryExpiresMs), apply: () => { reservations.delete(cand.id); } });
    const entry = st.fill;
    const exit = st.exit;
    const netR = st.r ?? 0;
    const notional = entry !== null ? entry * sizedQuantity : 0;
    const fundingCash = notional * ((st.fundingPct ?? result.funding.costPct) / 100);
    const feesCash = notional * ((result.entryExecution.fee.ratePct + result.exitExecution.fee.ratePct) / 100);
    const slippageCash = notional * ((result.entryExecution.slippagePct + result.exitExecution.slippagePct) / 100);
    const netPnl = netR * Math.abs(cand.plan.entry - cand.plan.stop) * sizedQuantity;
    if (entry !== null && exit !== null) {
      changes.push({ at: settlementAt, apply: () => {
        cash += netPnl;
        realisedDayPnl += netPnl;
        events.push({ timestampMs: settlementAt, type: "POSITION_UPDATE", tieKey: `equity:${cand.id}`, detail: `cash ${cash.toFixed(2)}` });
      } });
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
  sampleThrough(input.endMs);
  if (equityCurve.at(-1)?.timestampMs !== input.endMs) sample(input.endMs);
  else advance(input.endMs);
  const orderedEvents = sortEvents(events);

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
    decisions,
    equityCurve,
    metrics: {
      trades: ledger.length,
      approved: decisions.filter((d) => d.status === "APPROVED").length,
      rejected: decisions.filter((d) => d.status !== "APPROVED").length,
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
