/** Closed-candle market regime and its canonical research/reporting name. */
import type { FeatureReading } from "@/lib/indicators/features";
import { canonicalRegime, canonicalRegimeSide, type CanonicalRegime } from "@/lib/regimes";

/** Legacy names remain accepted when reading old snapshots and database rows. */
export type Regime = CanonicalRegime | "TRENDING_UP" | "TRENDING_DOWN" | "RANGING" | "VOLATILE";

export const REGIME_RULES = { minSlopeAtr: 0.5, volatileAtrRank: 0.95 } as const;

/**
 * TRENDING_BULL     EMA 20 > 50 > 200 and EMA50 rose at least 0.5 ATR in 10 bars.
 * TRENDING_BEAR     the mirror image.
 * HIGH_VOLATILITY_ANOMALY  ATR is above 95% of its last 100 readings without a confirmed trend.
 * RANGING_CHOP      anything else. UNKNOWN means the required features are not available.
 */
export function regimeOf(f: FeatureReading | null | undefined): CanonicalRegime {
  if (!f || f.ema200 === null || f.slopeAtr === null) return "UNKNOWN";
  if (f.emaStack === 1 && f.slopeAtr >= REGIME_RULES.minSlopeAtr) return "TRENDING_BULL";
  if (f.emaStack === -1 && f.slopeAtr <= -REGIME_RULES.minSlopeAtr) return "TRENDING_BEAR";
  // A confirmed trend has direct evidence. Without a trend, an unknown ATR
  // percentile must not silently become a calm ranging market.
  if (f.atrRank === null) return "UNKNOWN";
  if (f.atrRank >= REGIME_RULES.volatileAtrRank) return "HIGH_VOLATILITY_ANOMALY";
  return "RANGING_CHOP";
}

export const regimeSide = (r: Regime): 1 | -1 | 0 => canonicalRegimeSide(r);
export { canonicalRegime };
