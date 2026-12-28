/** Market regime of one frame, by fixed rules. Definitions are in REGIME_RULES so they can be shown and tested. */
import type { FeatureReading } from "@/lib/indicators/features";

export type Regime = "TRENDING_UP" | "TRENDING_DOWN" | "RANGING" | "VOLATILE" | "UNKNOWN";

export const REGIME_RULES = { minSlopeAtr: 0.5, volatileAtrRank: 0.95 } as const;

/**
 * VOLATILE       ATR is above 95% of its last 100 readings and the averages are not stacked.
 * TRENDING_UP    EMA 20 > 50 > 200 and EMA50 rose at least 0.5 ATR in 10 bars.
 * TRENDING_DOWN  the mirror image.
 * RANGING        anything else.
 */
export function regimeOf(f: FeatureReading | null | undefined): Regime {
  if (!f || f.ema200 === null || f.slopeAtr === null) return "UNKNOWN";
  if (f.emaStack === 1 && f.slopeAtr >= REGIME_RULES.minSlopeAtr) return "TRENDING_UP";
  if (f.emaStack === -1 && f.slopeAtr <= -REGIME_RULES.minSlopeAtr) return "TRENDING_DOWN";
  if (f.atrRank !== null && f.atrRank >= REGIME_RULES.volatileAtrRank) return "VOLATILE";
  return "RANGING";
}

export const regimeSide = (r: Regime) => (r === "TRENDING_UP" ? 1 : r === "TRENDING_DOWN" ? -1 : 0);
