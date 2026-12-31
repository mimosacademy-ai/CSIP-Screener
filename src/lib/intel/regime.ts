/**
 * Market regime with a memory. engine/regime.ts names one candle and may flip on every one; this
 * walks the closed candles in order and changes its mind only after several agree. It is computed from the
 * candles alone, so a restart gives the same answer and nothing has to be stored.
 */
import type { StrategySeries } from "@/lib/engine/confluence";
import { readFeatures, type FeatureReading } from "@/lib/indicators/features";
import { canonicalRegime, canonicalRegimeSide, regimePolicy } from "@/lib/regimes";

export { canonicalRegime, canonicalRegimeSide, regimePolicy };

export const REGIMES = ["STRONG_BULL", "WEAK_BULL", "STRONG_BEAR", "WEAK_BEAR", "RANGING", "HIGH_VOLATILITY", "LOW_VOLATILITY", "UNCERTAIN"] as const;
export type MarketRegime = (typeof REGIMES)[number];

/** The definitions, so that they can be shown and tested. Slopes are the change of EMA50 over ten candles, in ATR. */
export const REGIME_LIMITS = {
  /** From here a trend is strong. */
  strongSlope: 1.2,
  /** A trend starts here and ends only below `keepSlope`, so that it does not flicker around one number. */
  startSlope: 0.5,
  keepSlope: 0.3,
  highVolatility: 0.95,
  lowVolatility: 0.1,
  /** Closed candles in a row that must agree before the regime changes. */
  confirmBars: 3,
  /** With this many different readings in the last six candles there is no regime to speak of. */
  unsettled: 4,
} as const;

const L = REGIME_LIMITS;

/** What one closed candle says by itself. `held` is the regime in force, which a trend leaves later than it enters. */
export function rawRegime(f: FeatureReading, held: MarketRegime = "UNCERTAIN"): MarketRegime {
  if (f.ema200 === null || f.slopeAtr === null || f.ema20 === null || f.ema50 === null) return "UNCERTAIN";
  for (const side of [1, -1] as const) {
    const slope = side * f.slopeAtr;
    const names = side > 0 ? (["STRONG_BULL", "WEAK_BULL"] as const) : (["STRONG_BEAR", "WEAK_BEAR"] as const);
    const inForce = held === names[0] || held === names[1];
    const stacked = f.emaStack === side;
    // EMA50 on its side of EMA200 is enough for a weak trend; a strong one has all three in order.
    const leaning = side * (f.ema50 - f.ema200) > 0;
    if (stacked && slope >= L.strongSlope) return names[0];
    if (leaning && slope >= (inForce ? L.keepSlope : L.startSlope)) return names[1];
  }
  // A confirmed trend has direct evidence. Without one, missing volatility
  // evidence is uncertain, never a reason to classify the market as ranging.
  if (f.atrRank === null) return "UNCERTAIN";
  if (f.atrRank >= L.highVolatility) return "HIGH_VOLATILITY";
  if (f.atrRank <= L.lowVolatility) return "LOW_VOLATILITY";
  return "RANGING";
}

export type RegimeState = {
  regime: MarketRegime;
  /** How settled the reading is, 0 to 100: agreement of the last ten candles and distance from the limits. Not a forecast. */
  confidence: number;
  /** Closed candles since it was confirmed. */
  bars: number;
  sinceMs: number | null;
  /** A different reading that has not lasted long enough yet. */
  transition: { to: MarketRegime; seen: number; needed: number } | null;
  closeMs: number;
  evidence: string[];
};

/** Name of the regime at every candle, and the detail of the last one. */
export function regimePath(s: Pick<StrategySeries, "candles" | "features">, from = 0): { path: MarketRegime[]; last: RegimeState | null; changes: Array<{ atMs: number; from: MarketRegime; to: MarketRegime }> } {
  const path: MarketRegime[] = new Array(s.candles.length).fill("UNCERTAIN");
  const changes: Array<{ atMs: number; from: MarketRegime; to: MarketRegime }> = [];
  const raws: MarketRegime[] = [];
  let held: MarketRegime = "UNCERTAIN";
  let since = -1;
  let seen = 0;
  let next: MarketRegime | null = null;
  let f: FeatureReading | null = null;
  for (let i = from; i < s.candles.length; i++) {
    f = readFeatures(s.features, s.candles, i);
    const raw = rawRegime(f, held);
    raws.push(raw);
    if (raw === held) {
      seen = 0;
      next = null;
    } else {
      seen = raw === next ? seen + 1 : 1;
      next = raw;
      const mixed = new Set(raws.slice(-6)).size >= L.unsettled;
      const to: MarketRegime | null = seen >= L.confirmBars ? raw : mixed && held !== "UNCERTAIN" ? "UNCERTAIN" : null;
      if (to) {
        changes.push({ atMs: s.candles[i].closeTimeMs + 1, from: held, to });
        held = to;
        since = i;
        seen = 0;
        next = null;
      }
    }
    path[i] = held;
  }
  const n = s.candles.length;
  if (!f || !n) return { path, last: null, changes };
  const agree = raws.slice(-10).filter((r) => r === held).length / Math.min(10, raws.length);
  const slope = Math.abs(f.slopeAtr ?? 0);
  const margin = held.startsWith("STRONG") ? slope / (2 * L.strongSlope)
    : held.startsWith("WEAK") ? slope / L.strongSlope
    : held === "HIGH_VOLATILITY" || held === "LOW_VOLATILITY" ? Math.abs((f.atrRank ?? 0.5) - 0.5) * 2
    : held === "RANGING" ? 1 - slope / L.startSlope : 0;
  return {
    path, changes,
    last: {
      regime: held, bars: since < 0 ? n - from : n - 1 - since, sinceMs: since < 0 ? null : s.candles[since].closeTimeMs + 1, closeMs: s.candles[n - 1].closeTimeMs,
      confidence: held === "UNCERTAIN" ? 0 : Math.round(100 * (0.6 * agree + 0.4 * Math.max(0, Math.min(1, margin)))),
      transition: next ? { to: next, seen, needed: L.confirmBars } : null,
      evidence: evidenceOf(f),
    },
  };
}

function evidenceOf(f: FeatureReading): string[] {
  if (f.ema200 === null) return ["There are too few candles for EMA200"];
  return [
    f.emaStack === 1 ? "EMA 20, 50 and 200 are in rising order" : f.emaStack === -1 ? "EMA 20, 50 and 200 are in falling order" : "EMA 20, 50 and 200 are not in order",
    f.slopeAtr === null ? "The slope of EMA50 is not known" : `EMA50 moved ${f.slopeAtr >= 0 ? "+" : ""}${f.slopeAtr.toFixed(2)} ATR in ten candles`,
    f.atrRank === null ? "The volatility rank is not known" : `Volatility is above ${Math.round(f.atrRank * 100)}% of the last hundred candles`,
    f.rangePos === null ? "" : `Price is at ${Math.round(f.rangePos * 100)}% of the last swing range`,
  ].filter(Boolean);
}

/** Bull, bear or neither: a coarse side for grouping results. */
export const regimeGroup = (r: MarketRegime) => {
  const canonical = canonicalRegime(r);
  return canonical === "TRENDING_BULL" ? "BULL" : canonical === "TRENDING_BEAR" ? "BEAR" : canonical;
};
