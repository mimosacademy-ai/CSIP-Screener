/**
 * Turns the strategy evaluation (confluence.ts) into LONG / SHORT / WAIT decisions.
 * A candidate is a signal only when every gate passes; the score ranks signals and
 * shows how close a waiting setup is, it never overrides a gate.
 */
import {
  type AppSettings,
  type Direction,
  isActiveSignalTimeframe,
  isSignalTimeframe,
  type Timeframe,
  TF_LABEL,
  ratingForScore,
} from "@/lib/config";
import { evaluateConfluence, fmtPrice, HTF_CONFIRMATION, HTF_CONTEXT, type Gate, type ScorePart } from "./confluence";
import type { MtfResult } from "./mtf";
import { NO_FLOW, type FlowInput } from "./score";

export type InstrumentMeta = { symbol: string; tickSize: number; pricePrecision: number };
export type GateResult = Gate;
export type ScoreComponent = ScorePart;

export type CandidateEvaluation = {
  tf: Timeframe;
  direction: Direction;
  setup: boolean;
  score: number;
  rating: string;
  breakdown: ScorePart[];
  reasons: string[];
  conflicts: string[];
  gates: Gate[];
  triggerType: "BREAKOUT" | "PULLBACK";
  triggerPrice: number;
  entryZoneLow: number;
  entryZoneHigh: number;
  entryPrice: number;
  stopLoss: number | null;
  invalidationLevel: number | null;
  slSource: string;
  tp1: number;
  tp2: number;
  tp3: number;
  rrTp1: number;
  rrTp2: number;
  rrTp3: number;
  /** Reward to risk at TP3 after costs. */
  netRr: number | null;
  /** Open time of the candle carrying the SMC signal; identifies the setup. */
  anchorMs: number | null;
  atr: number;
  atrPct: number;
  notes: string[];
  /** Score inputs the exchange did not supply. */
  missing: string[];
  stopAtr: number | null;
};

export type SignalDecision = {
  symbol: string;
  action: "LONG" | "SHORT" | "WAIT";
  status: string;
  recommendedTf: Timeframe | null;
  recommended: CandidateEvaluation | null;
  bestCandidate: CandidateEvaluation | null;
  candidates: CandidateEvaluation[];
  score: number;
  rating: string;
  explanation: string[];
  invalidationReasons: string[];
  entryConfirmation: string[];
  provider: string;
};

/** Decimal places of a tick size, including ones JavaScript prints as 1e-7. */
export function tickDecimals(tickSize: number): number {
  if (!(tickSize > 0)) return 8;
  const [mantissa, exponent] = String(tickSize).split("e-");
  return Math.min(12, (mantissa.split(".")[1] ?? "").length + Number(exponent ?? 0));
}

export function roundToTick(price: number, tickSize: number, mode: "up" | "down" | "nearest"): number {
  if (!Number.isFinite(price) || !(tickSize > 0)) return price;
  // The epsilon keeps a price that is already on a tick from moving a whole tick.
  const steps = price / tickSize;
  const n = mode === "up" ? Math.ceil(steps - 1e-9) : mode === "down" ? Math.floor(steps + 1e-9) : Math.round(steps);
  return Number((n * tickSize).toFixed(tickDecimals(tickSize)));
}

export function evaluateCandidate(
  tf: Timeframe,
  direction: Direction,
  mtf: MtfResult,
  settings: AppSettings,
  meta: InstrumentMeta,
  flow: FlowInput = NO_FLOW,
): CandidateEvaluation {
  const analysis = mtf.analyses[tf];
  const frame = (t: Timeframe) => ({ tf: t, side: mtf.analyses[t]?.emaSide ?? 0, trend: mtf.analyses[t]?.smc.marketTrend ?? 0 });
  const r = evaluateConfluence(analysis.legs[direction], tf, HTF_CONFIRMATION[tf].map(frame), settings, flow, HTF_CONTEXT[tf].map(frame), mtf.provider);
  const long = direction === "LONG";
  const tick = meta.tickSize;
  // Rounded so that the stop never gets tighter and a target never gets further away.
  const target = (v: number) => roundToTick(v, tick, long ? "down" : "up");
  const [tp1, tp2, tp3] = r.tp.map(target);
  const entry = roundToTick(r.entry, tick, "nearest");
  const stop = r.stop === null ? null : roundToTick(r.stop, tick, long ? "down" : "up");
  const [rrTp1, rrTp2, rrTp3] = settings.tpR;
  return {
    tf,
    direction,
    setup: r.pass,
    score: r.score,
    rating: ratingForScore(r.score),
    breakdown: r.breakdown,
    reasons: r.gates.filter((g) => g.pass && g.name !== "Minimum score").map((g) => `${g.name}: ${g.reason}`),
    conflicts: r.gates.filter((g) => !g.pass).map((g) => `${g.name}: ${g.reason}`),
    gates: r.gates,
    triggerType: "BREAKOUT",
    triggerPrice: entry,
    entryZoneLow: roundToTick(r.zoneLow, tick, "down"),
    entryZoneHigh: roundToTick(r.zoneHigh, tick, "up"),
    entryPrice: entry,
    stopLoss: stop,
    invalidationLevel: r.invalidation === null ? null : roundToTick(r.invalidation, tick, "nearest"),
    slSource: r.stop === null ? "none" : `Swept ${long ? "low" : "high"} ${fmtPrice(r.invalidation)} with ${settings.slAtrBuffer} ATR of room, at least ${settings.minStopAtrMultiple} ATR away`,
    tp1,
    tp2,
    tp3,
    rrTp1,
    rrTp2,
    rrTp3,
    netRr: r.netRr,
    anchorMs: r.anchorMs,
    atr: analysis.atr.value,
    atrPct: analysis.atr.pctOfPrice,
    notes: [],
    missing: r.missing,
    stopAtr: r.stopAtr,
  };
}

function decide(symbol: string, candidates: CandidateEvaluation[], mtf: MtfResult, missing: string): SignalDecision {
  const ranked = [...candidates].sort((a, b) => Number(b.setup) - Number(a.setup) || b.score - a.score);
  const best = ranked[0] ?? null;
  const active = best?.setup ?? false;
  return {
    symbol,
    action: active ? best.direction : "WAIT",
    status: active ? "SETUP_DETECTED" : "WAIT",
    recommendedTf: best?.tf ?? null,
    recommended: best,
    bestCandidate: best,
    candidates,
    score: best?.score ?? 0,
    // Only a signal carries a rating; a waiting setup shows its score alone.
    rating: active ? best.rating : "NONE",
    explanation: !best
      ? [missing]
      : active
        ? [`${best.direction} on ${TF_LABEL[best.tf]}: every condition is met.`, ...best.reasons]
        : [`Closest setup is ${best.direction} on ${TF_LABEL[best.tf]}. Still missing:`, ...best.conflicts],
    invalidationReasons: best ? best.conflicts : [missing],
    entryConfirmation: active ? [`Enter between ${fmtPrice(best.entryZoneLow)} and ${fmtPrice(best.entryZoneHigh)}`] : [],
    provider: mtf.provider,
  };
}

/** Best setup across all signal timeframes (pair analysis page). `rules` holds the settings of each timeframe's own preset. */
export function decideSignal(
  symbol: string,
  mtf: MtfResult,
  settings: AppSettings,
  meta: InstrumentMeta,
  rules: Record<string, { settings: AppSettings }> = {},
  options: { research?: boolean } = {},
): SignalDecision {
  const candidates = settings.signalTimeframes
    .filter((tf) => isSignalTimeframe(tf) && (options.research === true || isActiveSignalTimeframe(tf)) && mtf.analyses[tf])
    .flatMap((tf) => (["LONG", "SHORT"] as const).map((d) => evaluateCandidate(tf, d, mtf, rules[tf]?.settings ?? settings, meta)));
  return decide(symbol, candidates, mtf, options.research === true ? "No research timeframe has enough candles yet." : "No production timeframe has enough candles yet.");
}

/** Independent decision for one timeframe, so 15M, 1H and 4H can differ on the same pair. */
export function decideSignalForTimeframe(
  symbol: string,
  tf: Timeframe,
  mtf: MtfResult,
  settings: AppSettings,
  meta: InstrumentMeta,
  options: { research?: boolean } = {},
): SignalDecision {
  const researchOnly = tf === "15m" && options.research !== true;
  const candidates = !researchOnly && isSignalTimeframe(tf) && mtf.analyses[tf]
    ? (["LONG", "SHORT"] as const).map((d) => evaluateCandidate(tf, d, mtf, settings, meta))
    : [];
  return decide(symbol, candidates, mtf, researchOnly
    ? "M15 is available only as an explicit research view; it cannot start a production signal."
    : `Not enough candles for ${TF_LABEL[tf]}.`);
}

/** V3 ranking comparator: rating bucket, then score, then entry validity, RR, freshness. */
export const RATING_ORDER: Record<string, number> = { "A+": 0, A: 1, B: 2, NONE: 3 };

export function compareSignals(
  a: { rating: string; score: number; entryStatus?: string; rrTp1?: number; detectedAtMs?: number },
  b: { rating: string; score: number; entryStatus?: string; rrTp1?: number; detectedAtMs?: number },
): number {
  const ra = RATING_ORDER[a.rating] ?? 3;
  const rb = RATING_ORDER[b.rating] ?? 3;
  if (ra !== rb) return ra - rb;
  if (a.score !== b.score) return b.score - a.score;
  const va = a.entryStatus === "VALID_ENTRY" ? 0 : 1;
  const vb = b.entryStatus === "VALID_ENTRY" ? 0 : 1;
  if (va !== vb) return va - vb;
  const rra = a.rrTp1 ?? 0;
  const rrb = b.rrTp1 ?? 0;
  if (rra !== rrb) return rrb - rra;
  const fa = a.detectedAtMs ?? 0;
  const fb = b.detectedAtMs ?? 0;
  return fb - fa;
}

