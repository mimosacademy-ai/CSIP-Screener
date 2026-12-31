/**
 * Four passing states of a market that the regime does not name: a trend that speeds up, a move that is running out,
 * a market wound up for a break, and a turn that began at stops. They describe the last closed candle, may hold
 * together, and decide nothing: they are kept with each signal so that its results can be compared by them.
 */
import type { StrategySeries } from "@/lib/engine/confluence";
import { FEATURES } from "@/lib/indicators/features";
import { isNum } from "@/lib/indicators/core";

export const CONDITIONS = ["ACCELERATION", "EXHAUSTION", "BREAKOUT_READY", "LIQUIDITY_REVERSAL"] as const;
export type MarketCondition = (typeof CONDITIONS)[number];

/** The definitions, so that they can be shown and tested. Slopes are the change of EMA50 over ten candles, in ATR. */
export const CONDITION_LIMITS = {
  /** The slope grew by this much over the last five candles, in the direction it already had. */
  slopeGain: 0.35, slopeBack: 5, minSlope: 0.5,
  /** Price is this far from EMA20, in ATR, while RSI is beyond this level and MACD has begun to shrink. */
  stretch: 2.5, rsi: 70,
  /** The Bollinger Bands are among the narrowest fifth of the last hundred candles. */
  narrow: 0.2, narrowBars: 100,
  /** Stops beyond a swing were taken and price turned the structure round within this many candles. */
  sweepBars: 6,
} as const;
const L = CONDITION_LIMITS;

export function conditionsAt(s: Pick<StrategySeries, "candles" | "features" | "smc" | "macd">, i: number): MarketCondition[] {
  const out: MarketCondition[] = [];
  const f = s.features;
  const slope = (k: number) => (f.ema50[k] - f.ema50[k - FEATURES.slopeBars]) / f.atr[k];
  const now = slope(i), before = slope(i - L.slopeBack);
  if (isNum(now) && isNum(before) && Math.abs(now) >= L.minSlope && Math.sign(now) === Math.sign(before) && Math.abs(now) - Math.abs(before) >= L.slopeGain) out.push("ACCELERATION");
  const far = (s.candles[i].close - f.ema20[i]) / f.atr[i];
  const side = Math.sign(far), rsi = side > 0 ? f.rsi[i] : 100 - f.rsi[i], hist = s.macd.hist;
  if (isNum(far) && Math.abs(far) >= L.stretch && rsi >= L.rsi && side * (hist[i] - hist[i - 1]) < 0) out.push("EXHAUSTION");
  const width = (k: number) => (f.bbUpper[k] - f.bbLower[k]) / f.bbMid[k];
  if (i >= L.narrowBars && isNum(width(i))) {
    let below = 0;
    for (let k = i - L.narrowBars; k < i; k++) if (width(k) < width(i)) below++;
    if (below / L.narrowBars <= L.narrow) out.push("BREAKOUT_READY");
  }
  for (const [sweep, turn] of [[s.smc.bullSweep, s.smc.bullCHoCH], [s.smc.bearSweep, s.smc.bearCHoCH]]) {
    let turned = -1;
    for (let k = i; k > i - L.sweepBars && k >= 0; k--) if (turn[k]) { turned = k; break; }
    if (turned >= 0 && sweep.slice(Math.max(0, turned - L.sweepBars), turned + 1).some(Boolean)) { out.push("LIQUIDITY_REVERSAL"); break; }
  }
  return out;
}
