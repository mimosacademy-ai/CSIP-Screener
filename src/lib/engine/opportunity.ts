/**
 * Weighted opportunity detection. Pure: closed candles in, graded opportunities out.
 *
 * The strict strategy (confluence.ts) needs every condition at once. Here each of ten strategies can start an
 * opportunity by itself, for longs and shorts apart, and everything else is evidence that adds to or takes away
 * from a score. Only four things still refuse one: too few candles, volatility outside the band, a stop further
 * away than the limit, and costs that eat too much of the risk.
 *
 *   detector fires on a closed candle -> levels and hard checks -> five weighted parts -> grade A, B or C
 *
 * A grade says how much of the evidence agrees. It is not a chance of winning.
 */
import { TF_MS, type AppSettings, type Direction, type OpportunityStrategy, type Timeframe } from "@/lib/config";
import { asiSide } from "@/lib/indicators/asi";
import { type CandleLike, isNum } from "@/lib/indicators/core";
import { buildSeries, emaSideAt, ENTRY_FRAME, HTF_CONTEXT, type HtfSide, type StrategySeries } from "./confluence";
import { type FunnelStep, htfLookup, type ReplayResult, type ReplayTrade } from "./replay";
import { conditionsAt, type MarketCondition } from "@/lib/intel/conditions";
import { type MarketRegime, regimePath } from "@/lib/intel/regime";
import { regimePolicy as policyForRegime, type RegimePolicy } from "@/lib/regimes";
import { familyOf, type Family } from "@/lib/lab/space";
import { regimeOf } from "./regime";
import { FEATURES, featureSeries, readFeatures } from "@/lib/indicators/features";
import { grossRiskReward, levelProblem, netRiskReward, newTrade, roundTripCostPct, stepTrade, type PriceBar, type TradePlan, type TradeState } from "./trade";

export type OpportunityKind = "TREND_FOLLOWING" | "PULLBACK" | "MOMENTUM_BREAKOUT" | "EARLY_REVERSAL" | "COUNTER_TREND";
export type Grade = "A" | "B" | "C";
export type PartKey = keyof AppSettings["opportunities"]["weights"];
/** `value` runs from 0 to 1. A reading that does not exist counts half and is named in `missing`. */
export type OpportunityPart = { key: PartKey; weight: number; value: number };

export type Opportunity = {
  direction: Direction;
  /** The strategy that started it, then any others that fired on the same candle. They are one opportunity, not several. */
  strategies: OpportunityStrategy[];
  kind: OpportunityKind;
  /** Points on the scale all timeframes share. */
  score: number;
  /** The plain sum of the five parts, before it was put on that scale. */
  raw: number;
  grade: Grade;
  parts: OpportunityPart[];
  supports: string[];
  against: string[];
  missing: string[];
  htf: HtfSide[];
  /** Price that has to trade before there is an entry. */
  trigger: number;
  plan: TradePlan;
  rr: number;
  netRr: number;
  stopAtr: number;
  /** Fees, slippage and funding as a share of the money at risk. */
  costShare: number;
  atrPct: number;
};

const SQUEEZE_BARS = 100;
/** Order matters: when several fire on one candle the first one names the opportunity. */
const ORDER: OpportunityStrategy[] = ["RSI_DIVERGENCE", "FVG_RETURN", "RETEST", "RANGE_FADE", "STRUCTURE_SHIFT", "BREAKOUT", "VOLATILITY", "PULLBACK", "SR_REACTION", "TREND", "EARLY_REVERSAL", "EMA_TREND", "MACD_SHIFT", "RSI_RECOVERY"];
const REVERSALS: OpportunityStrategy[] = ["STRUCTURE_SHIFT", "SR_REACTION", "EARLY_REVERSAL", "RSI_RECOVERY", "RANGE_FADE", "RSI_DIVERGENCE"];
/** A broken level is worth a retest for this many candles. */
const RETEST_BARS = 12;
/** A low counts as a turn once this many candles after it stayed above it; that is when the divergence is known. */
const PIVOT_BARS = 2;
const DIVERGENCE_BARS = 40;
/** A gap left by a break of structure may be returned to for this many candles. */
const GAP_BARS = 20;

type At = { s: StrategySeries; i: number; sign: 1 | -1; o: AppSettings["opportunities"] };

/** Highest high (or lowest low) of the `n` candles before bar i. NaN until there are enough. */
function extreme(c: CandleLike[], i: number, n: number, sign: number): number {
  if (i < n) return NaN;
  let v = sign > 0 ? -Infinity : Infinity;
  for (let k = i - n; k < i; k++) v = sign > 0 ? Math.max(v, c[k].high) : Math.min(v, c[k].low);
  return v;
}
/** Has `value` moved from the other side of `level` to this one on bar i? */
const crossed = (sign: number, before: number, now: number, level = 0) => isNum(before) && isNum(now) && sign * (before - level) <= 0 && sign * (now - level) > 0;

/** Was the band width of the candle before among the narrowest fifth of the last hundred? */
function squeezed(s: StrategySeries, i: number): boolean {
  const f = s.features;
  const width = (k: number) => (f.bbUpper[k] - f.bbLower[k]) / f.bbMid[k];
  const w = width(i - 1);
  if (i - 1 < SQUEEZE_BARS || !isNum(w)) return false;
  let below = 0;
  for (let k = i - 1 - SQUEEZE_BARS; k < i - 1; k++) if (width(k) < w) below++;
  return below / SQUEEZE_BARS <= 0.2;
}

/** One rule per strategy. Each asks for an event on bar i, so a state that lasts does not fire again and again. */
const DETECT: Record<OpportunityStrategy, (a: At) => boolean> = {
  TREND: ({ s, i, sign }) => (sign > 0 ? s.smc.bullBOS[i] && !s.smc.bullCHoCH[i] : s.smc.bearBOS[i] && !s.smc.bearCHoCH[i]),
  STRUCTURE_SHIFT: ({ s, i, sign }) => (sign > 0 ? s.smc.bullCHoCH : s.smc.bearCHoCH)[i],
  BREAKOUT: ({ s, i, sign, o }) => {
    const c = s.candles;
    const beyond = (k: number) => sign * (c[k].close - extreme(c, k, o.breakoutBars, sign)) > 0;
    return i > o.breakoutBars && s.features.relVolume[i] >= o.breakoutVolume && beyond(i) && !beyond(i - 1);
  },
  VOLATILITY: ({ s, i, sign }) => {
    const c = s.candles[i];
    const band = (sign > 0 ? s.features.bbUpper : s.features.bbLower)[i];
    return isNum(band) && sign * (c.close - band) > 0 && c.high - c.low >= 1.5 * s.atr[i - 1] && squeezed(s, i);
  },
  PULLBACK: ({ s, i, sign }) => {
    const { ema20, ema50, ema200 } = s.features;
    const c = s.candles;
    if (!(sign * (ema20[i] - ema50[i]) > 0 && sign * (c[i].close - ema200[i]) > 0)) return false;
    const dip = sign > 0 ? Math.min(c[i].low, c[i - 1].low) : Math.max(c[i].high, c[i - 1].high);
    return sign * (c[i - 1].close - ema20[i - 1]) <= 0 && sign * (c[i].close - ema20[i]) > 0 && sign * (c[i].close - c[i].open) > 0 && sign * (dip - ema50[i]) > -0.5 * s.atr[i];
  },
  EARLY_REVERSAL: ({ s, i, sign }) => (sign > 0 ? s.vmc.buySignal[i] || s.vmc.buySignalDiv[i] : s.vmc.sellSignal[i] || s.vmc.sellSignalDiv[i]),
  EMA_TREND: ({ s, i, sign }) => {
    const { ema20, ema50, ema200 } = s.features;
    return crossed(sign, ema20[i - 1] - ema50[i - 1], ema20[i] - ema50[i]) && sign * (s.candles[i].close - ema200[i]) > 0;
  },
  // From the far side of zero, so it marks the end of a move against, not the middle of a move along.
  MACD_SHIFT: ({ s, i, sign }) => crossed(sign, s.macd.hist[i - 1], s.macd.hist[i]) && sign * s.macd.macd[i] < 0 && sign * (s.vmc.wt1[i] - s.vmc.wt2[i]) > 0,
  RSI_RECOVERY: ({ s, i, sign, o }) => crossed(sign, s.features.rsi[i - 1], s.features.rsi[i], sign > 0 ? o.rsiLow : 100 - o.rsiLow),
  SR_REACTION: ({ s, i, sign }) => (sign > 0 ? s.smc.bullSweep : s.smc.bearSweep)[i],
  // The level broke lately, price came back to it, never closed far behind it, and now turns away again.
  RETEST: ({ s, i, sign, o }) => {
    const c = s.candles, atr = s.atr[i];
    if (!(sign * (c[i].close - c[i].open) > 0 && sign * (c[i].close - c[i - 1].close) > 0)) return false;
    for (let k = i - 2; k >= Math.max(o.breakoutBars + 1, i - RETEST_BARS); k--) {
      const level = extreme(c, k, o.breakoutBars, sign);
      if (!(sign * (c[k].close - level) > 0 && sign * (c[k - 1].close - level) <= 0)) continue;
      const near = (b: CandleLike) => sign * ((sign > 0 ? b.low : b.high) - level) <= 0.25 * atr;
      const held = c.slice(k + 1, i).every((b) => sign * (b.close - level) > -0.5 * atr);
      return held && sign * (c[i].close - level) > 0 && (near(c[i]) || near(c[i - 1]));
    }
    return false;
  },
  // Closed outside the band, now back inside, with no slope to speak of: the middle is the nearer end.
  RANGE_FADE: ({ s, i, sign }) => {
    const band = sign > 0 ? s.features.bbLower : s.features.bbUpper;
    const slope = (s.features.ema50[i] - s.features.ema50[i - FEATURES.slopeBars]) / s.atr[i];
    return isNum(band[i - 1]) && Math.abs(slope) < 0.5 && crossed(sign, s.candles[i - 1].close - band[i - 1], s.candles[i].close - band[i]);
  },
  // Price made a further extreme than the turn before it and RSI did not. Known only when the second turn is confirmed.
  RSI_DIVERGENCE: ({ s, i, sign }) => {
    const c = s.candles, { rsi } = s.features;
    const k = i - PIVOT_BARS;
    if (k < DIVERGENCE_BARS + 5) return false;
    // Turned over for a short, so that lower is further on both sides.
    const px = (n: number) => sign * (sign > 0 ? c[n].low : c[n].high);
    const strength = (n: number) => (sign > 0 ? rsi[n] : 100 - rsi[n]);
    for (let n = k - 5; n <= i; n++) if (n !== k && px(n) <= px(k)) return false;
    let p = k - 6;
    for (let n = k - DIVERGENCE_BARS; n < k - 5; n++) if (px(n) < px(p)) p = n;
    return px(k) < px(p) && strength(p) < 35 && strength(k) > strength(p) + 3 && sign * (c[i].close - c[i].open) > 0;
  },
  // A break of structure left a gap behind it, price comes back into the gap for the first time, and turns away from it.
  FVG_RETURN: ({ s, i, sign }) => {
    const c = s.candles, atr = s.atr[i], { smc } = s;
    if (smc.marketTrend[i] !== sign || !(sign * (c[i].close - c[i].open) > 0)) return false;
    const [gaps, bos, turn] = sign > 0 ? [smc.bullFVG, smc.bullBOS, smc.bullCHoCH] : [smc.bearFVG, smc.bearBOS, smc.bearCHoCH];
    for (let g = i - 1; g >= Math.max(3, i - GAP_BARS); g--) {
      if (!gaps[g]) continue;
      const near = sign > 0 ? c[g].low : c[g].high, far = sign > 0 ? c[g - 2].high : c[g - 2].low;
      if (sign * (near - far) < 0.25 * atr) continue;
      // The break is the candle that made the gap, or one of its neighbours.
      if (![g - 2, g - 1, g].some((k) => bos[k] || turn[k])) continue;
      const reached = (b: CandleLike) => sign * ((sign > 0 ? b.low : b.high) - near) <= 0;
      return reached(c[i]) && !c.slice(g + 1, i).some(reached) && sign * (c[i].close - far) > 0;
    }
    return false;
  },
};

/** The strategies that fire on closed candle i, in one direction. */
export function detect(s: StrategySeries, i: number, direction: Direction, cfg: AppSettings): OpportunityStrategy[] {
  if (i < 2) return [];
  const a: At = { s, i, sign: direction === "LONG" ? 1 : -1, o: cfg.opportunities };
  return ORDER.filter((id) => cfg.opportunities.strategies[id] && DETECT[id](a));
}

/** With or against the trend of the market it starts in. In a market without a trend it is neither. */
export function sideOf(regime: MarketRegime, direction: Direction): "WITH" | "AGAINST" | "NONE" {
  const trend = regime.endsWith("BULL") ? 1 : regime.endsWith("BEAR") ? -1 : 0;
  return trend === 0 ? "NONE" : (direction === "LONG" ? 1 : -1) === trend ? "WITH" : "AGAINST";
}
/** Does an approved configuration keep this strategy from starting here? */
export const skipped = (skip: readonly string[], strategy: OpportunityStrategy, regime: MarketRegime, direction: Direction) =>
  skip.some((rule) => {
    const [a, b, c] = rule.split("|");
    return (a === "*" || a === strategy) && (b === "*" || b === regime) && (c === "*" || c === sideOf(regime, direction));
  });

/** Weighted mean of checks. Null means the reading does not exist. */
type Check = [name: string, weight: number, got: boolean | number | null];

/** How the evidence of bar i stands for one direction. The same readings for every strategy, so grades compare. */
export function weigh(s: StrategySeries, i: number, direction: Direction, htf: HtfSide[], levels: { stopAtr: number; costShare: number }, cfg: AppSettings, entry: HtfSide | null = null) {
  const sign = direction === "LONG" ? 1 : -1;
  const o = cfg.opportunities;
  const f = readFeatures(s.features, s.candles, i);
  const { smc, vmc, macd, asi } = s;
  const bar = s.candles[i];
  const supports: string[] = [], against: string[] = [], missing: string[] = [];
  const mean = (checks: Check[]) => {
    let got = 0, total = 0;
    for (const [name, weight, v] of checks) {
      total += weight;
      if (v === null) {
        missing.push(name);
        got += weight / 2;
        continue;
      }
      const share = Math.max(0, Math.min(1, Number(v)));
      got += weight * share;
      if (share >= 0.6) supports.push(name);
      else if (share <= 0.4) against.push(name);
    }
    return got / total;
  };
  const side = (v: number) => (v === 0 || !isNum(v) ? null : v === sign);
  const hist = macd.hist[i];
  const span = bar.high - bar.low;
  const late = f.stretchAtr === null ? null : sign * f.stretchAtr;
  const vol = f.atrRank;
  const value: Record<PartKey, number> = {
    htf: mean(htf.flatMap((h): Check[] => {
      const w = h.tf === "1d" ? 1 : 2;
      return [[`${h.tf} side of EMA200`, 1.2 * w, side(h.side)], [`${h.tf} structure`, 0.8 * w, side(h.trend ?? 0)]];
    })),
    structure: mean([
      ["structure", 3, side(smc.marketTrend[i])],
      ["swings", 2, f.swing === "UNKNOWN" ? null : f.swing === "MIXED" ? 0.5 : (f.swing === "HH_HL") === sign > 0],
      ["liquidity sweep", 2, (sign > 0 ? smc.bullSweepActive : smc.bearSweepActive)[i]],
      ["fair value gap", 1.5, (sign > 0 ? smc.bullFvgRecent : smc.bearFvgRecent)[i]],
      ["EMA200", 1.5, side(emaSideAt(s, i, cfg.confluence.emaWarmupBars))],
    ]),
    // MACD, WaveTrend, RSI and ASI all follow the same closes, so together they are one part and never four.
    momentum: mean([
      ["MACD", 3.5, !isNum(hist) ? null : sign * hist > 0 ? 1 : sign * (hist - macd.hist[i - 1]) > 0 ? 0.5 : 0],
      ["WaveTrend", 3.5, sign * (vmc.wt1[i] - vmc.wt2[i]) > 0],
      ["RSI", 1.5, f.rsi === null ? null : sign > 0 ? f.rsi > 45 && f.rsi < 70 : f.rsi < 55 && f.rsi > 30],
      ["ASI", 1.5, side(asiSide(asi.asi, asi.asiSmooth, i, cfg.asi))],
    ]),
    timing: mean([
      ["distance from EMA20", 4, late === null ? null : late <= 1 ? 1 : late >= 3 ? 0 : (3 - late) / 2],
      ["candle close", 3, span > 0 ? (sign > 0 ? bar.close - bar.low : bar.high - bar.close) / span : 0.5],
      ["volume", 3, f.relVolume === null ? null : f.relVolume / 1.5],
      ...(entry?.trend ? [[`${entry.tf} structure`, 2, side(entry.trend)] as Check] : []),
    ]),
    risk: mean([
      ["cost against risk", 5, 1 - levels.costShare / (2 * o.maxCostShare)],
      ["stop distance", 3, 1 - Math.max(0, levels.stopAtr - o.minStopAtr) / (2 * Math.max(0.1, o.maxStopAtr - o.minStopAtr))],
      ["volatility", 2, vol === null ? null : vol >= 0.95 ? 0 : 1],
    ]),
  };
  const parts = (Object.keys(o.weights) as PartKey[]).map((key) => ({ key, weight: o.weights[key], value: value[key] }));
  return { parts, supports, against, missing, score: Math.round(parts.reduce((a, p) => a + p.weight * p.value, 0)) };
}

/**
 * The same 100 points mean the same thing on M15, H1 and H4. Raw points do not: some timeframes reach them more
 * often. So each timeframe has the raw points that 60%, 75% and 90% of its own past candidates stayed below, and
 * these become 55, 70 and 85. Nothing is added for a timeframe, and the order inside one never changes.
 * Measured on the older part of the history only; see docs/KAJIAN-STRATEGI.md, study 6.
 */
export const SCORE_SCALE: Partial<Record<Timeframe, readonly [number, number, number]>> = { "15m": [57, 63, 72], "1h": [57, 64, 72], "4h": [58, 65, 75] };
const ANCHORS = [55, 70, 85] as const;
export function fairScore(raw: number, tf: Timeframe): number {
  const own = SCORE_SCALE[tf];
  if (!own) return raw;
  const from = [0, ...own, 100], to = [0, ...ANCHORS, 100];
  const k = Math.max(1, from.findIndex((x) => raw <= x));
  return Math.round(to[k - 1] + ((raw - from[k - 1]) / (from[k] - from[k - 1])) * (to[k] - to[k - 1]));
}

/** A needs the higher timeframes and the structure behind it, whatever the total is. */
export function gradeOf(score: number, parts: OpportunityPart[], cfg: AppSettings): Grade | null {
  const { grades } = cfg.opportunities;
  const v = (key: PartKey) => parts.find((p) => p.key === key)?.value ?? 0;
  if (score >= grades.A && v("htf") >= 0.6 && v("structure") >= 0.5) return "A";
  return score >= grades.B ? "B" : score >= grades.C ? "C" : null;
}

function kindOf(main: OpportunityStrategy, htfValue: number): OpportunityKind {
  if (main === "BREAKOUT" || main === "VOLATILITY") return "MOMENTUM_BREAKOUT";
  if (main === "PULLBACK") return "PULLBACK";
  if (htfValue >= 0.5) return "TREND_FOLLOWING";
  return REVERSALS.includes(main) ? "EARLY_REVERSAL" : "COUNTER_TREND";
}

export type Refusal = "Data" | "Volatility" | "Stop distance" | "Costs" | "Score";

/** Levels, hard checks and grade for strategies that fired. A string says which check refused it. */
export function assess(s: StrategySeries, i: number, direction: Direction, strategies: OpportunityStrategy[], tf: Timeframe, htf: HtfSide[], cfg: AppSettings, triggerAt?: number, entry: HtfSide | null = null): Opportunity | Refusal {
  const o = cfg.opportunities;
  const sign = direction === "LONG" ? 1 : -1;
  const bar = s.candles[i];
  const atr = s.atr[i];
  if (i + 1 < cfg.confluence.emaWarmupBars || !isNum(atr) || !(atr > 0) || !isNum(s.ema[i])) return "Data";
  const atrPct = (atr / bar.close) * 100;
  // Volatility grows with the square root of time, so limits set for another timeframe are carried over.
  const scale = Math.sqrt(TF_MS[tf] / TF_MS[cfg.preferredTimeframe]);
  if (atrPct < cfg.minAtrPctOfPrice * scale || atrPct > cfg.maxAtrPctOfPrice * scale) return "Volatility";
  // Entry only once price trades beyond the signal candle, so a candle that is not followed up costs nothing.
  const waits = triggerAt !== undefined || o.entry === "BREAK";
  const trigger = triggerAt ?? (waits ? (sign > 0 ? bar.high : bar.low) : bar.close);
  const tol = o.entryToleranceAtr * atr;
  const last = sign > 0 ? Math.min(bar.low, extreme(s.candles, i, o.stopLookback, -1)) : Math.max(bar.high, extreme(s.candles, i, o.stopLookback, 1));
  const costPct = roundTripCostPct(cfg);
  const cost = (trigger * costPct) / 100;
  // Beyond the last extreme, and never so near that costs decide the trade.
  const distance = Math.max(sign * (trigger - last) + o.stopBufferAtr * atr, o.minStopAtr * atr, cost / o.maxCostShare);
  const stopAtr = distance / atr;
  if (stopAtr > o.maxStopAtr) return cost / o.maxCostShare > o.maxStopAtr * atr ? "Costs" : "Stop distance";
  const stop = trigger - sign * distance;
  const tp = o.tpR.map((m) => trigger + sign * distance * m) as [number, number, number];
  if (levelProblem(direction, trigger, stop, tp)) return "Stop distance";
  const costShare = cost / distance;
  const w = weigh(s, i, direction, htf, { stopAtr, costShare }, cfg, entry);
  const score = fairScore(w.score, tf);
  const grade = gradeOf(score, w.parts, cfg);
  if (!grade) return "Score";
  const part = (key: PartKey) => w.parts.find((p) => p.key === key)?.value ?? 0;
  const { needs, reach } = o;
  if (part("htf") < needs.htf || part("structure") < needs.structure || part("momentum") < needs.momentum) return "Score";
  const stretch = (sign * (bar.close - s.features.ema20[i])) / atr;
  if (stretch < reach.min || stretch > reach.max) return "Score";
  const confirmedMs = bar.closeTimeMs + 1;
  const plan: TradePlan = {
    direction, entry: trigger, stop, tp, confirmedMs,
    zoneLow: waits && sign > 0 ? trigger : trigger - tol,
    zoneHigh: waits && sign < 0 ? trigger : trigger + tol,
    entryExpiresMs: confirmedMs + o.validityCandles * TF_MS[tf],
    maxHoldMs: o.maxHoldBars * TF_MS[tf],
    trail: o.trailAtr > 0 ? o.trailAtr * atr : null,
  };
  return {
    direction, strategies, kind: kindOf(strategies[0], w.parts.find((p) => p.key === "htf")?.value ?? 0.5), score, raw: w.score, grade, parts: w.parts,
    supports: w.supports, against: w.against, missing: w.missing, htf, trigger, plan,
    rr: grossRiskReward(trigger, stop, tp[2]) ?? 0, netRr: netRiskReward(trigger, stop, tp[2], costPct), stopAtr, costShare, atrPct,
  };
}

export type FollowedOpportunity = Opportunity & { index: number; state: TradeState; regime: MarketRegime; regimePolicy?: RegimePolicy; conditions: MarketCondition[]; readings: Readings };
export type OpportunityInput = { tf: Timeframe; candles: CandleLike[]; htf: Partial<Record<Timeframe, CandleLike[]>>; settings: AppSettings; fromMs?: number; series?: StrategySeries; /** Readings of the frames around it, when they are computed already. */ lookups?: Partial<Record<Timeframe, ReturnType<typeof htfLookup>>>; regimes?: MarketRegime[] };
export type OpportunityRun = { list: FollowedOpportunity[]; refused: Record<Refusal | "Cooldown", number>; fired: number; /** Kept from starting by the configuration. */ unsuited: number; watching: Array<Opportunity & { regime: MarketRegime; regimePolicy?: RegimePolicy }> };

const TREND_FAMILIES = new Set<Family>(["TREND_FOLLOWING", "PULLBACK", "MOMENTUM_BREAKOUT", "BREAKOUT_RETEST", "SMC_ENTRY"]);
/** Quant rules decide eligibility; the anomaly flag remains for the separate volatility-veto review. */
function regimeEligible(strategy: OpportunityStrategy, regime: MarketRegime): boolean {
  const policy = policyForRegime(regime);
  if (policy.failClosed) return false;
  if (policy.regime === "RANGING_CHOP" && TREND_FAMILIES.has(familyOf(strategy) as Family)) return false;
  return true;
}

const round = (v: number | null | undefined) => (v == null || !Number.isFinite(v) ? null : Number(v.toPrecision(5)));
/** The indicator values of the signal candle, kept with the signal so that its result can be explained later without computing anything again. */
export function readingsAt(s: StrategySeries, i: number) {
  const f = readFeatures(s.features, s.candles, i);
  return {
    close: round(s.candles[i].close), ema: [round(f.ema20), round(f.ema50), round(f.ema200)], slope: round(f.slopeAtr), rsi: round(f.rsi), macd: [round(s.macd.macd[i]), round(s.macd.hist[i])], wt: [round(s.vmc.wt1[i]), round(s.vmc.wt2[i])],
    atr: round(s.atr[i]), atrRank: round(f.atrRank), volume: round(f.relVolume), stretch: round(f.stretchAtr), range: round(f.rangePos), swing: f.swing, trend: s.smc.marketTrend[i],
  };
}
export type Readings = ReturnType<typeof readingsAt>;

/** Always by the standard periods, so that a regime means the same under every configuration. */
export function regimesOf(series: StrategySeries, s: AppSettings): MarketRegime[] {
  const p = s.featurePeriods;
  const standard = p.emaFast === FEATURES.emaFast && p.emaMid === FEATURES.emaMid && p.emaSlow === FEATURES.emaSlow;
  return regimePath(standard ? series : { candles: series.candles, features: featureSeries(series.candles, series.smc) }).path;
}

export const barOf = (b: CandleLike): PriceBar => ({ openMs: b.openTimeMs, closeMs: b.closeTimeMs, open: b.open, high: b.high, low: b.low, close: b.close });

/**
 * Finds every opportunity in a series and follows each to where it stands on the last candle. The live list and the
 * backtest both come from here. A bar uses its own and earlier candles only, higher timeframes count once they have
 * closed, and an entry is possible from the next candle on.
 */
export function findOpportunities({ tf, candles, htf, settings: s, fromMs = 0, series = buildSeries(candles, s), lookups = {}, regimes = regimesOf(series, s) }: OpportunityInput): OpportunityRun {
  const o = s.opportunities;
  const frames = HTF_CONTEXT[tf].map((t) => ({ tf: t, at: lookups[t] ?? htfLookup(htf[t] ?? [], s) }));
  // Read at the close of the signal candle, like the frames above. Without its candles the check is left out.
  const below = ENTRY_FRAME[tf];
  const lower = below && htf[below]?.length ? { tf: below, at: lookups[below] ?? htfLookup(htf[below], s) } : null;
  // No reading at that time is the same as no finer candles: it is left out and costs nothing.
  const entryAt = (i: number): HtfSide | null => {
    const x = lower?.at(candles[i].closeTimeMs);
    return lower && x?.trend ? { tf: lower.tf, ...x } : null;
  };
  const context = (i: number): HtfSide[] => frames.map((x) => ({ tf: x.tf, ...x.at(candles[i].closeTimeMs) }));
  const cost = roundTripCostPct(s);
  const run: OpportunityRun = { list: [], refused: { Data: 0, Volatility: 0, "Stop distance": 0, Costs: 0, Score: 0, Cooldown: 0 }, fired: 0, unsuited: 0, watching: [] };
  // Longs and shorts are found apart: one never hides the other.
  const freeFrom: Record<Direction, number> = { LONG: 0, SHORT: 0 };
  for (let i = 2; i < candles.length; i++) {
    if (candles[i].openTimeMs < fromMs) continue;
    let ctx: HtfSide[] | null = null;
    for (const direction of ["LONG", "SHORT"] as const) {
      const all = detect(series, i, direction, s);
      if (!all.length) continue;
      run.fired++;
      // Data adequacy is a refusal, not an unsuited regime. Check it before
      // the regime policy can discard every strategy on a short history.
      if (i + 1 < s.confluence.emaWarmupBars || !isNum(series.atr[i]) || !(series.atr[i] > 0) || !isNum(series.ema[i])) {
        run.refused.Data++;
        continue;
      }
      const strategies = all.filter((x) => regimeEligible(x, regimes[i]) && (!o.skip.length || !skipped(o.skip, x, regimes[i], direction)));
      if (!strategies.length) {
        run.unsuited++;
        continue;
      }
      if (i < freeFrom[direction]) {
        run.refused.Cooldown++;
        continue;
      }
      const found = assess(series, i, direction, strategies, tf, (ctx ??= context(i)), s, undefined, entryAt(i));
      if (typeof found === "string") {
        run.refused[found]++;
        continue;
      }
      const turned = direction === "LONG" ? series.smc.bearCHoCH : series.smc.bullCHoCH;
      let state = newTrade();
      let j = i;
      while (state.phase !== "CLOSED" && j + 1 < candles.length) {
        state = stepTrade(found.plan, state, barOf(candles[++j]), cost);
        if (state.phase === "PENDING" && turned[j]) state = { ...state, phase: "CLOSED", status: "INVALIDATED", closedMs: candles[j].closeTimeMs };
      }
      // While it waits or runs there is no second one on the same side; after it ends, a short pause.
      freeFrom[direction] = state.phase === "CLOSED" ? Math.max(j, i + o.cooldownCandles) : candles.length;
      run.list.push({ ...found, index: i, state, regime: regimes[i], regimePolicy: policyForRegime(regimes[i]), conditions: conditionsAt(series, i), readings: readingsAt(series, i) });
    }
  }
  const last = candles.length - 1;
  if (last >= 2) for (const direction of ["LONG", "SHORT"] as const) {
    if (freeFrom[direction] > last) continue;
    const next = forming(series, last, direction, s);
    if (!next || !regimeEligible(next.strategy, regimes[last]) || skipped(o.skip, next.strategy, regimes[last], direction)) continue;
    const found = assess(series, last, direction, [next.strategy], tf, context(last), s, next.trigger, entryAt(last));
    if (typeof found !== "string") run.watching.push({ ...found, regime: regimes[last], regimePolicy: policyForRegime(regimes[last]) });
  }
  return run;
}

/** Something that has not happened yet: price just under a break, or resting in a trend. The trigger is where it would start. */
function forming(s: StrategySeries, i: number, direction: Direction, cfg: AppSettings): { strategy: OpportunityStrategy; trigger: number } | null {
  if (detect(s, i, direction, cfg).length) return null;
  const sign = direction === "LONG" ? 1 : -1;
  const { ema20, ema50, ema200 } = s.features;
  const { close } = s.candles[i];
  const atr = s.atr[i];
  const on = cfg.opportunities.strategies;
  if (!(sign * (ema20[i] - ema50[i]) > 0 && sign * (close - ema200[i]) > 0)) return null;
  if (on.PULLBACK && sign * (close - ema20[i]) < 0 && sign * (close - ema50[i]) > 0) return { strategy: "PULLBACK", trigger: ema20[i] };
  const edge = extreme(s.candles, i + 1, cfg.opportunities.breakoutBars, sign);
  const left = sign * (edge - close);
  return on.BREAKOUT && left > 0 && left <= 0.75 * atr ? { strategy: "BREAKOUT", trigger: edge } : null;
}

/** The same shape the strict replay returns, so both are measured by the same code (replay.ts, summarize). */
export function asReplay(run: OpportunityRun, symbol: string, series: StrategySeries): ReplayResult {
  const trades: ReplayTrade[] = [];
  let unfilled = 0, openAtEnd = 0;
  for (const x of run.list) {
    const { plan, state: st } = x;
    if (st.phase !== "CLOSED") openAtEnd++;
    else if (st.fill === null || st.r === null) unfilled++;
    else trades.push({
      symbol, direction: x.direction, signalMs: plan.confirmedMs, entryMs: st.filledMs as number, exitMs: st.closedMs as number,
      entry: st.fill, stop: plan.stop, tp: plan.tp, exit: st.exit as number, status: st.status, tpHit: st.tpHit, r: st.r, mfe: st.mfe, mae: st.mae, score: x.score,
      holdBars: Math.round(((st.closedMs as number) - plan.confirmedMs) / (series.candles[1].openTimeMs - series.candles[0].openTimeMs)), ambiguous: st.ambiguous,
      regime: regimeOf(readFeatures(series.features, series.candles, x.index)),
    });
  }
  const funnel: FunnelStep[] = [{ name: "A strategy fired", count: run.fired }, { name: "Passed the checks", count: run.list.length }];
  return { trades, signals: run.list.length, unfilled, openAtEnd, funnel, setups: [] };
}
