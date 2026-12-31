/**
 * Is the entry timing better than chance? The strategy's own setups are moved to
 * other times in the same pair, keeping direction, stop size in ATR, targets and
 * costs. Each draw moves every setup of every pair by the same share of the window,
 * so setups that came together stay together.
 */
import type { AppSettings } from "@/lib/config";
import type { CandleLike } from "@/lib/indicators/core";
import { makeReplayCost } from "./costing";
import type { ExecutionCostQuote } from "./execution";
import { newTrade, stepTradeWithOrdering, type PriceBar, type TradePlan, type TradeState } from "./trade";

export const DRAWS = 200;
/** Evenly spread, away from 0 and 1 where a setup would land next to itself. */
export const SHIFTS = Array.from({ length: DRAWS }, (_, k) => 0.02 + (0.96 * (k + 0.5)) / DRAWS);

/** Total R and number of closed trades of each draw. Adding two of these combines two pairs. */
export type ChanceDraws = { sums: number[]; counts: number[] };

/** `setups` are the plans with the index of the candle they were made on. */
export function chanceDraws(
  candles: CandleLike[],
  atr: number[],
  setups: Array<{ index: number; plan: TradePlan }>,
  fromMs: number,
  s: AppSettings,
  shifts = SHIFTS,
  costFor?: (plan: TradePlan, bar: PriceBar, state: TradeState, signalIndex: number) => ExecutionCostQuote,
): ChanceDraws {
  const defaultCost = makeReplayCost({ settings: s, candles, atr });
  const quoteFor = costFor ?? defaultCost;
  const found = candles.findIndex((c) => c.openTimeMs >= fromMs);
  const lo = found < 0 ? candles.length : found;
  const n = candles.length - lo;
  const sums = shifts.map(() => 0);
  const counts = shifts.map(() => 0);
  shifts.forEach((share, k) => {
    for (const { index, plan } of setups) {
      let j = lo + ((index - lo + Math.round(share * n)) % n);
      const moved = movePlan(plan, candles[j], atr[j] / atr[index]);
      if (!moved) continue;
      let st = newTrade();
      // The moved signal candle is fixed for the whole trade. In particular, do
      // not let each later exit candle change the entry volatility reading.
      const signalIndex = j;
      while (st.phase !== "CLOSED" && j + 1 < candles.length) {
        const b = candles[++j];
        st = stepTradeWithOrdering(
          moved,
          st,
          { openMs: b.openTimeMs, closeMs: b.closeTimeMs, open: b.open, high: b.high, low: b.low, close: b.close },
          (bar, state) => quoteFor(moved, bar, state, signalIndex),
          "STOP_FIRST",
        );
      }
      if (st.phase !== "CLOSED" || st.fill === null || st.r === null) continue;
      sums[k] += st.r;
      counts[k]++;
    }
  });
  return { sums, counts };
}

/** The same plan made at another candle: distances scale with ATR. */
function movePlan(p: TradePlan, at: CandleLike, scale: number): TradePlan | null {
  if (!Number.isFinite(scale) || scale <= 0) return null;
  const level = (v: number) => at.close + (v - p.entry) * scale;
  const later = at.closeTimeMs + 1 - p.confirmedMs;
  const tp = p.tp.map(level) as [number, number, number];
  const stop = level(p.stop);
  if (stop <= 0 || tp[2] <= 0) return null;
  return { ...p, trail: p.trail ? p.trail * scale : null, entry: at.close, zoneLow: level(p.zoneLow), zoneHigh: level(p.zoneHigh), stop, tp, confirmedMs: p.confirmedMs + later, entryExpiresMs: p.entryExpiresMs + later };
}

/** Null when any part is missing, because a partial sum would compare different trades. */
export function mergeDraws(parts: Array<ChanceDraws | null | undefined>): ChanceDraws | null {
  const [first] = parts;
  if (!first || parts.some((p) => p?.sums.length !== first.sums.length)) return null;
  const add = (key: keyof ChanceDraws) => first[key].map((_, k) => parts.reduce((a, p) => a + (p as ChanceDraws)[key][k], 0));
  return { sums: add("sums"), counts: add("counts") };
}

export type ChanceComparison = {
  /** Average R per trade of each draw, lowest first. */
  averages: number[];
  mean: number;
  /** Middle 95% of the draws. */
  range: [number, number];
  /** Share of draws, 0 to 1, that did at least as well as the strategy. */
  asGood: number;
};

export function compareWithChance(avgR: number, draws: ChanceDraws | null | undefined): ChanceComparison | null {
  if (!draws) return null;
  const averages = draws.sums.flatMap((r, k) => (draws.counts[k] ? [r / draws.counts[k]] : [])).sort((a, b) => a - b);
  if (!averages.length) return null;
  const at = (q: number) => averages[Math.round(q * (averages.length - 1))];
  return {
    averages,
    mean: averages.reduce((a, b) => a + b, 0) / averages.length,
    range: [at(0.025), at(0.975)],
    asGood: averages.filter((a) => a >= avgR).length / averages.length,
  };
}
