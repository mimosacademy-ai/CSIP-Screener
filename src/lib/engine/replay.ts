/**
 * Historical replay of the strategy. Pure: candles in, trades and statistics out.
 *
 * It calls the same evaluation (confluence.ts) and the same trade lifecycle
 * (trade.ts) as the live scanner. A setup is judged on closed candles, higher
 * frames contribute only candles already closed at that moment, and the earliest
 * possible fill is the next candle's open.
 */
import { type AppSettings, type Direction, type Timeframe } from "@/lib/config";
import { type CandleLike, closes, ema } from "@/lib/indicators/core";
import { smcSeries } from "@/lib/indicators/smc";
import { buildSeries, emaSideAt, evaluateConfluence, HTF_CONFIRMATION, HTF_CONTEXT, planFrom, readLeg, type ConfluenceResult, type StrategySeries } from "./confluence";
import { chanceDraws, mergeDraws, type ChanceDraws } from "./chance";
import { makeReplayCost } from "./costing";
import { type ExecutionContext, type OrderType } from "./execution";
import { fundingCostForMode, type FundingEvent } from "./funding";
import { regimeOf, type Regime } from "./regime";
import { NO_FLOW } from "./score";
import { newTrade, roundTripCostPct, stepTradeWithOrdering, type TradeCostQuote, type TradePlan, type TradeState } from "./trade";

export type ReplayTrade = {
  symbol: string;
  direction: Direction;
  signalMs: number;
  entryMs: number;
  exitMs: number;
  entry: number;
  stop: number;
  tp: [number, number, number];
  exit: number;
  status: string;
  tpHit: number;
  r: number;
  mfe: number;
  mae: number;
  score: number;
  holdBars: number;
  ambiguous: boolean;
  /** Regime of the signal timeframe when the signal appeared. */
  regime?: Regime;
  /** Actual/estimated cost quote used for this result. */
  cost?: TradeCostQuote;
  /** Target-first bound when the candle order is ambiguous. */
  alternativeR?: number | null;
  alternativeStatus?: string;
  alternativeCost?: TradeCostQuote;
};

/** One setup that met every condition, and where its trade stands on the last candle. */
export type ReplaySetup = { anchorMs: number; score: number; plan: TradePlan; state: TradeState };

/** How many SMC signals survived each condition in turn. */
export type FunnelStep = { name: string; count: number };

export type SliceStats = { trades: number; winRateTp1: number | null; avgR: number; profitFactor: number | null };
export type Segment = SliceStats & { segment: number; fromMs: number; toMs: number };

export type BacktestMetrics = {
  /** Setups that passed every condition. */
  totalSignals: number;
  /** Setups that never filled. */
  unfilled: number;
  /** Trades still open when the data ends; not counted anywhere else. */
  openAtEnd: number;
  closedTrades: number;
  wins: number;
  losses: number;
  timeExits: number;
  winRateTp1: number | null;
  winRateTp2: number | null;
  winRateTp3: number | null;
  /** 95% Wilson interval of the win rate, in percent. */
  winRateRange: [number, number] | null;
  avgR: number;
  totalR: number;
  profitFactor: number | null;
  maxDrawdownR: number;
  avgHoldBars: number;
  maxConsecutiveWins: number;
  maxConsecutiveLosses: number;
  costPerTradePct: number;
  byDirection: Record<Direction, SliceStats & { totalR: number }>;
  inSample: SliceStats;
  outOfSample: SliceStats;
  segments: Segment[];
  ambiguousCandles: number;
  funnel: FunnelStep[];
  /** The same setups at other times. Missing in results stored before it was added. */
  chance?: ChanceDraws | null;
  assumptions: string[];
  /** Loader-level coverage is retained even when no trade closes. */
  fundingComplete?: boolean;
  fundingWarning?: string;
};

/** 95% Wilson score interval, in percent. */
export function wilson(wins: number, n: number, z = 1.96): [number, number] | null {
  if (n <= 0) return null;
  const p = wins / n;
  const denom = 1 + (z * z) / n;
  const centre = p + (z * z) / (2 * n);
  const margin = z * Math.sqrt((p * (1 - p)) / n + (z * z) / (4 * n * n));
  return [Math.max(0, (centre - margin) / denom) * 100, Math.min(1, (centre + margin) / denom) * 100];
}

/** Gate names grouped into the funnel's steps, in order. */
const FUNNEL: Array<{ name: string; ok: (r: ConfluenceResult) => boolean }> = [
  { name: "Ultimate SMC signal", ok: (r) => gatePass(r, "Data") && gatePass(r, "Ultimate SMC") },
  { name: "VuManChu agrees", ok: (r) => gatePass(r, "VuManChu") },
  { name: "EMA, MACD, ASI and ATR confirm", ok: (r) => ["EMA", "MACD", "ASI", "ATR"].every((g) => gatePass(r, g)) },
  { name: "Higher timeframes agree", ok: (r) => gatePass(r, "Higher timeframes") },
  { name: "Stop, reward and score accepted", ok: (r) => r.pass },
];
function gatePass(r: ConfluenceResult, prefix: string): boolean {
  return r.gates.filter((g) => g.name.startsWith(prefix)).every((g) => g.pass);
}

/** Side of EMA200 on the last higher-frame candle already closed at time `ms`. */
export function htfSideLookup(candles: CandleLike[], s: AppSettings): (ms: number) => number {
  const series = { candles, ema: ema(closes(candles), s.emaPeriod) };
  let cursor = -1;
  return (ms) => {
    if (cursor >= 0 && candles[cursor].closeTimeMs > ms) cursor = -1;
    while (cursor + 1 < candles.length && candles[cursor + 1].closeTimeMs <= ms) cursor++;
    return cursor < 0 ? 0 : emaSideAt(series, cursor, s.confluence.emaWarmupBars);
  };
}

/** EMA200 and SMC trend of a higher frame. Several replays read the same candles, so they are computed once for as long as those are held. */
const higher = new WeakMap<CandleLike[], { key: string; ema: number[]; trend: number[] }>();
function higherFrame(candles: CandleLike[], s: AppSettings) {
  const key = `${s.emaPeriod} ${candles.length} ${JSON.stringify(s.smc)}`;
  const known = higher.get(candles);
  if (known?.key === key) return known;
  const made = { key, ema: ema(closes(candles), s.emaPeriod), trend: candles.length ? smcSeries(candles, { ...s.smc, emaLength: s.emaPeriod, tp1Atr: 1, tp2Atr: 2, tp3Atr: 3 }).marketTrend : [] };
  higher.set(candles, made);
  return made;
}

/** Side of EMA200 and SMC trend of a higher frame, as known at time `ms`. */
export function htfLookup(candles: CandleLike[], s: AppSettings) {
  const { ema: average, trend } = higherFrame(candles, s);
  let cursor = -1;
  return (ms: number) => {
    if (cursor >= 0 && candles[cursor].closeTimeMs > ms) cursor = -1;
    while (cursor + 1 < candles.length && candles[cursor + 1].closeTimeMs <= ms) cursor++;
    return cursor < 0 ? { side: 0, trend: 0 } : { side: emaSideAt({ candles, ema: average }, cursor, s.confluence.emaWarmupBars), trend: trend[cursor] };
  };
}

export type ReplayInput = {
  symbol: string;
  tf: Timeframe;
  candles: CandleLike[];
  htf: Partial<Record<Timeframe, CandleLike[]>>;
  settings: AppSettings;
  /** Setups before this time are ignored; earlier candles only warm the indicators up. */
  fromMs?: number;
  /** Skip the comparison with random entry times. */
  noChance?: boolean;
  /** The indicators of these candles, when they are computed already. */
  series?: StrategySeries;
  /** Exchange and order-type context for fees and slippage. */
  exchange?: string;
  execution?: ExecutionContext;
  /** Settled funding events on the same exchange/symbol. Omitted means no history was supplied; an empty array explicitly means none were found. */
  funding?: FundingEvent[];
  /** Coverage metadata from the loader, including failures with no events. */
  fundingProvenance?: { complete: boolean; warning?: string };
  entryOrder?: OrderType;
  exitOrder?: OrderType;
};

export type ReplayResult = {
  trades: ReplayTrade[];
  signals: number;
  unfilled: number;
  openAtEnd: number;
  funnel: FunnelStep[];
  setups: ReplaySetup[];
  chance?: ChanceDraws | null;
  fundingComplete?: boolean;
  fundingWarning?: string;
};

export function replay({
  symbol, tf, candles, htf, settings: s, fromMs = 0, noChance,
  series = buildSeries(candles, s), execution = {}, funding, fundingProvenance,
  entryOrder = "LIMIT", exitOrder = "MARKET", exchange,
}: ReplayInput): ReplayResult {
  const forming = [...candles, ...Object.values(htf).flat()].find((c) => c.inProgress);
  if (forming) throw new Error(`Replay requires closed candles; forming bar ${forming.openTimeMs} was supplied`);
  const frames = HTF_CONTEXT[tf].map((t) => ({ tf: t, at: htfLookup(htf[t] ?? [], s) }));
  const costFor = makeReplayCost({ settings: s, candles, atr: series.atr, symbol, exchange, execution, funding, entryOrder, exitOrder });
  const trades: ReplayTrade[] = [];
  const setups: Array<ReplaySetup & { index: number }> = [];
  const reached = new Map<string, number>(); // anchor -> furthest funnel step
  const used = new Set<string>();
  let signals = 0;
  let unfilled = 0;
  let openAtEnd = 0;
  let busyUntil = -1;

  for (let i = 1; i < candles.length; i++) {
    if (candles[i].openTimeMs < fromMs) continue;
    for (const direction of ["LONG", "SHORT"] as const) {
      const leg = readLeg(series, i, direction, s);
      if (leg.smc.anchorMs === null) continue;
      const key = `${direction}:${leg.smc.anchorMs}`;
      const context = frames.map((x) => ({ tf: x.tf, ...x.at(candles[i].closeTimeMs) }));
      const result = evaluateConfluence(leg, tf, context.filter((x) => HTF_CONFIRMATION[tf].includes(x.tf)), s, NO_FLOW, context);
      let depth = 0;
      while (depth < FUNNEL.length && FUNNEL[depth].ok(result)) depth++;
      reached.set(key, Math.max(reached.get(key) ?? 0, depth));
      // One position per pair and frame, one attempt per SMC signal.
      if (!result.pass || used.has(key) || i <= busyUntil) continue;
      used.add(key);
      signals++;
      const plan = planFrom(result, tf, candles[i].closeTimeMs + 1, s);
      let st: TradeState = newTrade();
      let alternative: TradeState = newTrade();
      let alternativeR: number | null = null;
      let alternativeStatus: string | null = null;
      let j = i;
      while ((st.phase !== "CLOSED" || alternative.phase !== "CLOSED") && j + 1 < candles.length) {
        j++;
        const b = candles[j];
        const bar = { openMs: b.openTimeMs, closeMs: b.closeTimeMs, open: b.open, high: b.high, low: b.low, close: b.close };
        if (st.phase !== "CLOSED") st = stepTradeWithOrdering(plan, st, bar, (bar, state) => costFor(plan, bar, state), "STOP_FIRST");
        if (alternative.phase !== "CLOSED") alternative = stepTradeWithOrdering(plan, alternative, bar, (bar, state) => costFor(plan, bar, state), "TARGET_FIRST");
        // As live: structure turning before the entry ends the setup.
        const turned = (direction === "LONG" ? series.smc.bearCHoCH : series.smc.bullCHoCH)[j];
        if (st.phase === "PENDING" && turned) st = { ...st, phase: "CLOSED", status: "INVALIDATED" };
        if (alternative.phase === "PENDING" && turned) alternative = { ...alternative, phase: "CLOSED", status: "INVALIDATED" };
        if (st.ambiguous || alternative.ambiguous) {
          alternativeR = alternative.r;
          alternativeStatus = alternative.status;
        }
      }
      busyUntil = j;
      setups.push({ index: i, anchorMs: leg.smc.anchorMs, score: result.score, plan, state: st });
      if (st.phase !== "CLOSED") {
        openAtEnd++;
      } else if (st.fill === null || st.r === null) {
        unfilled++;
      } else {
        trades.push({
          symbol, direction, signalMs: plan.confirmedMs, entryMs: st.filledMs as number, exitMs: st.closedMs as number,
          entry: st.fill, stop: plan.stop, tp: plan.tp, exit: st.exit as number, status: st.status, tpHit: st.tpHit,
          r: st.r, mfe: st.mfe, mae: st.mae, score: result.score, holdBars: j - i, ambiguous: st.ambiguous || alternative.ambiguous,
          regime: regimeOf(leg.features), cost: st.cost,
          ...(st.ambiguous || alternative.ambiguous ? {
            alternativeR,
            alternativeStatus: alternativeStatus ?? (alternative.phase === "CLOSED" ? alternative.status : "OPEN_AT_END"),
            alternativeCost: alternative.cost,
          } : {}),
        });
      }
    }
  }
  const depths = [...reached.values()];
  return {
    trades, signals, unfilled, openAtEnd,
    setups: setups.map(({ anchorMs, score, plan, state }) => ({ anchorMs, score, plan, state })),
    funnel: FUNNEL.map((f, k) => ({ name: f.name, count: depths.filter((d) => d > k).length })),
    chance: noChance ? null : chanceDraws(candles, series.atr, setups, fromMs, s, undefined, (plan, bar, state, signalIndex) => costFor(plan, bar, state, signalIndex)),
    ...(fundingProvenance ? {
      fundingComplete: fundingProvenance.complete,
      ...(fundingProvenance.warning ? { fundingWarning: fundingProvenance.warning } : {}),
    } : {}),
  };
}

const isWin = (t: ReplayTrade) => t.tpHit >= 1;
const isLoss = (t: ReplayTrade) => t.status === "STOP_LOSS_HIT";

function slice(list: ReplayTrade[]): SliceStats {
  const wins = list.filter(isWin).length;
  const decided = wins + list.filter(isLoss).length;
  const up = list.reduce((a, t) => a + Math.max(0, t.r), 0);
  const down = list.reduce((a, t) => a + Math.max(0, -t.r), 0);
  return {
    trades: list.length,
    winRateTp1: decided ? (wins / decided) * 100 : null,
    avgR: list.length ? (up - down) / list.length : 0,
    // Undefined without a losing trade; reported as null rather than infinity.
    profitFactor: down > 0 ? up / down : null,
  };
}

export function summarize(run: ReplayResult, s: AppSettings, fromMs: number, toMs: number): BacktestMetrics {
  const trades = [...run.trades].sort((a, b) => a.exitMs - b.exitMs);
  const all = slice(trades);
  const wins = trades.filter(isWin).length;
  const losses = trades.filter(isLoss).length;
  const decided = wins + losses;
  let equity = 0;
  let peak = 0;
  let drawdown = 0;
  let winRun = 0;
  let lossRun = 0;
  let maxWins = 0;
  let maxLosses = 0;
  for (const t of trades) {
    equity += t.r;
    peak = Math.max(peak, equity);
    drawdown = Math.max(drawdown, peak - equity);
    winRun = isWin(t) ? winRun + 1 : 0;
    lossRun = isLoss(t) ? lossRun + 1 : 0;
    maxWins = Math.max(maxWins, winRun);
    maxLosses = Math.max(maxLosses, lossRun);
  }
  const cut = Math.floor(trades.length * 0.7);
  const byDirection = (d: Direction) => {
    const list = trades.filter((t) => t.direction === d);
    return { ...slice(list), totalR: list.reduce((a, t) => a + t.r, 0) };
  };
  const step = (toMs - fromMs) / 4;
  const segments = [0, 1, 2, 3].map((k) => {
    const from = fromMs + k * step;
    const to = k === 3 ? toMs + 1 : from + step;
    return { segment: k + 1, ...slice(trades.filter((t) => t.signalMs >= from && t.signalMs < to)), fromMs: Math.round(from), toMs: Math.round(to) };
  });
  const share = (n: number) => (decided ? (trades.filter((t) => t.tpHit >= n).length / decided) * 100 : null);
  const meanCost = trades.length
    ? trades.reduce((sum, t) => sum + (t.cost?.totalPct ?? roundTripCostPct(s)), 0) / trades.length
    : roundTripCostPct(s);
  return {
    totalSignals: run.signals,
    unfilled: run.unfilled,
    openAtEnd: run.openAtEnd,
    closedTrades: trades.length,
    wins,
    losses,
    timeExits: trades.length - decided,
    winRateTp1: all.winRateTp1,
    winRateTp2: share(2),
    winRateTp3: share(3),
    winRateRange: wilson(wins, decided),
    avgR: all.avgR,
    totalR: equity,
    profitFactor: all.profitFactor,
    maxDrawdownR: drawdown,
    avgHoldBars: trades.length ? trades.reduce((a, t) => a + t.holdBars, 0) / trades.length : 0,
    maxConsecutiveWins: maxWins,
    maxConsecutiveLosses: maxLosses,
    costPerTradePct: meanCost,
    byDirection: { LONG: byDirection("LONG"), SHORT: byDirection("SHORT") },
    inSample: slice(trades.slice(0, cut)),
    outOfSample: slice(trades.slice(cut)),
    segments,
    ambiguousCandles: trades.filter((t) => t.ambiguous).length,
    funnel: run.funnel,
    chance: run.chance ?? null,
    ...(run.fundingComplete !== undefined ? { fundingComplete: run.fundingComplete } : {}),
    ...(run.fundingWarning ? { fundingWarning: run.fundingWarning } : {}),
    assumptions: [
      "Setups are judged on closed candles; the earliest fill is the next candle's open.",
      `A setup waits ${s.entryExpiryCandles} candles for price to trade in its entry zone, then expires.`,
      s.trailAtr > 0
        ? `Half is closed at TP1. The stop of the other half moves to entry, then follows the best price at ${s.trailAtr} ATR.`
        : "Half is closed at TP1 and the stop moves to entry; a quarter closes at TP2 and a quarter at TP3.",
      "A change of character the other way before the entry cancels the setup.",
      "Order book and spread are not available, so those parts of the score count half and the agents' live objections are not replayed. Funding provenance and estimated-window counts are stored with each trade cost.",
      "When one candle touches both the stop and a target, the stop counts first.",
      `Costs per trade: ${roundTripCostPct(s).toFixed(2)}% of position size (fee ${s.feeRatePct}% and slippage ${s.slippagePct}% per side, funding ${s.fundingReservePct}%). These are estimates.`,
      `One position at a time per pair and timeframe, held at most ${s.maxHoldBars} candles. The live limit on signals open at once is not applied here.`,
      "Win means TP1 was reached before the stop. Time exits count towards R but not the win rate.",
      ...(run.fundingWarning ? [`Funding coverage warning: ${run.fundingWarning}`] : []),
    ],
  };
}

/** Joins runs of several pairs into one, for a combined summary. */
export function mergeRuns(runs: ReplayResult[]): ReplayResult {
  const warnings = [...new Set(runs.flatMap((r) => r.fundingWarning ? [r.fundingWarning] : []))];
  const fundingComplete = runs.length > 0 && runs.every((r) => r.fundingComplete === true)
    ? true
    : runs.some((r) => r.fundingComplete === false) ? false : undefined;
  return {
    trades: runs.flatMap((r) => r.trades),
    signals: runs.reduce((a, r) => a + r.signals, 0),
    unfilled: runs.reduce((a, r) => a + r.unfilled, 0),
    openAtEnd: runs.reduce((a, r) => a + r.openAtEnd, 0),
    setups: runs.flatMap((r) => r.setups),
    funnel: FUNNEL.map((f, k) => ({ name: f.name, count: runs.reduce((a, r) => a + (r.funnel[k]?.count ?? 0), 0) })),
    chance: mergeDraws(runs.map((r) => r.chance)),
    ...(fundingComplete !== undefined ? { fundingComplete } : {}),
    ...(warnings.length ? { fundingWarning: warnings.join(" ") } : {}),
  };
}
