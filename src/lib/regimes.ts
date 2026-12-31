/** Canonical regime names shared by replay, research and agent risk policy. */
export const CANONICAL_REGIMES = [
  "TRENDING_BULL",
  "TRENDING_BEAR",
  "RANGING_CHOP",
  "HIGH_VOLATILITY_ANOMALY",
  "UNKNOWN",
] as const;
export type CanonicalRegime = (typeof CANONICAL_REGIMES)[number];

/** Map both the engine and the older research vocabulary without losing history. */
export function canonicalRegime(value: string | null | undefined): CanonicalRegime {
  switch (value) {
    case "TRENDING_BULL":
    case "TRENDING_UP":
    case "STRONG_BULL":
    case "WEAK_BULL":
      return "TRENDING_BULL";
    case "TRENDING_BEAR":
    case "TRENDING_DOWN":
    case "STRONG_BEAR":
    case "WEAK_BEAR":
      return "TRENDING_BEAR";
    case "RANGING_CHOP":
    case "RANGING":
    case "LOW_VOLATILITY":
      return "RANGING_CHOP";
    case "HIGH_VOLATILITY_ANOMALY":
    case "HIGH_VOLATILITY":
    case "VOLATILE":
      return "HIGH_VOLATILITY_ANOMALY";
    default:
      return "UNKNOWN";
  }
}

export function canonicalRegimeSide(value: string | null | undefined): 1 | -1 | 0 {
  const regime = canonicalRegime(value);
  return regime === "TRENDING_BULL" ? 1 : regime === "TRENDING_BEAR" ? -1 : 0;
}

export type RegimePolicy = {
  regime: CanonicalRegime;
  /** Whether a trend-following candidate may be considered. */
  trendFollowing: boolean;
  /** Whether a mean-reversion/range candidate may be considered. */
  meanReversion: boolean;
  /** High-volatility anomaly requires an explicit quant/AI veto review. */
  volatilityVetoRequired: boolean;
  /** Unknown data fails closed for new candidates. */
  failClosed: boolean;
};

/** Deterministic handling, not a probability of winning or a trading instruction. */
export function regimePolicy(value: string | null | undefined): RegimePolicy {
  const regime = canonicalRegime(value);
  switch (regime) {
    case "TRENDING_BULL":
    case "TRENDING_BEAR":
      return { regime, trendFollowing: true, meanReversion: false, volatilityVetoRequired: false, failClosed: false };
    case "RANGING_CHOP":
      return { regime, trendFollowing: false, meanReversion: true, volatilityVetoRequired: false, failClosed: false };
    case "HIGH_VOLATILITY_ANOMALY":
      return { regime, trendFollowing: false, meanReversion: false, volatilityVetoRequired: true, failClosed: false };
    default:
      return { regime: "UNKNOWN", trendFollowing: false, meanReversion: false, volatilityVetoRequired: false, failClosed: true };
  }
}
