/**
 * V3 explainable feature-family scoring with evidence independence (P0 §2.3).
 *
 * Price-derived oscillators (MACD, ASI, RSI, momentum, price structure) share a
 * single underlying driver and therefore cannot each add an independent
 * confirmation. Correlated evidence is discounted by an independence penalty;
 * missing/stale microstructure feeds are penalised, never treated as neutral
 * confirmations.
 */
import { clamp, finite, type MicrostructureFeatures, type QualityStatus } from "./types";
import { REGIME_ELIGIBILITY, type RegimeDirection, type V3Regime } from "./regimeV3";

export const FEATURE_FAMILIES = [
  "PRICE_STRUCTURE",
  "TREND_MOMENTUM",
  "DERIVATIVES_POSITIONING",
  "AGGRESSOR_FLOW",
  "LIQUIDITY_ORDERBOOK",
  "FUNDING_BASIS",
  "LIQUIDATION_STRESS",
  "VOLATILITY_REGIME",
] as const;
export type FeatureFamily = (typeof FEATURE_FAMILIES)[number];

/** Families that are largely driven by the same closed price path. */
export const PRICE_DRIVEN_FAMILIES: readonly FeatureFamily[] = ["PRICE_STRUCTURE", "TREND_MOMENTUM", "VOLATILITY_REGIME"];

export type FamilyEvidence = {
  family: FeatureFamily;
  /** Signed directional evidence in [-1, 1]; null means unavailable. */
  value: number | null;
  weight: number;
  provenance: "MEASURED" | "MISSING" | "STALE" | "ESTIMATED";
  detail: string;
};

export type ScoreDecomposition = {
  score: number;
  direction: "LONG" | "SHORT" | "NEUTRAL";
  confidence: number;
  /** Headline score after independence discounts (used for approval). */
  scoreAdjustedBasis?: boolean;
  /** Unpenalised weighted evidence magnitude, for explainability only. */
  rawEvidence: number;
  /** Signed weighted evidence before independence discounts. */
  rawSignedEvidence: number;
  /** Signed weighted evidence after independence discounts (drives score and direction). */
  adjustedSignedEvidence: number;
  /** Counterfactual score before independence discounts; never used for approval. */
  rawScore: number;
  independencePenalty: number;
  qualityPenalty: number;
  families: Array<{
    family: FeatureFamily;
    value: number | null;
    weight: number;
    effectiveWeight: number;
    contribution: number;
    provenance: FamilyEvidence["provenance"];
    detail: string;
  }>;
  correlatedPairs: Array<{ a: FeatureFamily; b: FeatureFamily; correlation: number; discount: number }>;
  vetoes: string[];
  regime: V3Regime;
};

export type RegimeWeights = Record<FeatureFamily, number>;

/** Family weights by regime. They sum to 100 per regime. */
export const REGIME_WEIGHTS: Record<V3Regime, RegimeWeights> = {
  TREND: {
    PRICE_STRUCTURE: 16, TREND_MOMENTUM: 18, DERIVATIVES_POSITIONING: 12, AGGRESSOR_FLOW: 14,
    LIQUIDITY_ORDERBOOK: 10, FUNDING_BASIS: 8, LIQUIDATION_STRESS: 8, VOLATILITY_REGIME: 14,
  },
  CHOP: {
    PRICE_STRUCTURE: 10, TREND_MOMENTUM: 8, DERIVATIVES_POSITIONING: 14, AGGRESSOR_FLOW: 18,
    LIQUIDITY_ORDERBOOK: 20, FUNDING_BASIS: 10, LIQUIDATION_STRESS: 6, VOLATILITY_REGIME: 14,
  },
  LOW_VOL_SQUEEZE: {
    PRICE_STRUCTURE: 14, TREND_MOMENTUM: 10, DERIVATIVES_POSITIONING: 16, AGGRESSOR_FLOW: 18,
    LIQUIDITY_ORDERBOOK: 18, FUNDING_BASIS: 8, LIQUIDATION_STRESS: 6, VOLATILITY_REGIME: 10,
  },
  HIGH_VOL_PANIC: {
    PRICE_STRUCTURE: 8, TREND_MOMENTUM: 8, DERIVATIVES_POSITIONING: 10, AGGRESSOR_FLOW: 14,
    LIQUIDITY_ORDERBOOK: 18, FUNDING_BASIS: 10, LIQUIDATION_STRESS: 24, VOLATILITY_REGIME: 8,
  },
  UNCERTAIN: {
    PRICE_STRUCTURE: 12, TREND_MOMENTUM: 12, DERIVATIVES_POSITIONING: 12, AGGRESSOR_FLOW: 12,
    LIQUIDITY_ORDERBOOK: 12, FUNDING_BASIS: 12, LIQUIDATION_STRESS: 12, VOLATILITY_REGIME: 16,
  },
};

export type VetoConfig = {
  /** Reject when any used observation is stale or inconsistent. */
  vetoStaleData: boolean;
  /** Reject when a liquidation cascade is active. */
  vetoCascade: boolean;
  /** Reject when |basis divergence| exceeds this many basis points. */
  maxBasisDivergenceBps: number | null;
  /** Minimum fraction of total family weight that must be measured. */
  minMeasuredWeightPct: number;
  /** Minimum score required for approval; null defers to settings. */
  minScore: number | null;
};

export const DEFAULT_VETO_CONFIG: VetoConfig = {
  vetoStaleData: true,
  vetoCascade: true,
  maxBasisDivergenceBps: 100,
  minMeasuredWeightPct: 55,
  minScore: 70,
};

export type ScoreV3Input = {
  evidence: readonly FamilyEvidence[];
  regime: V3Regime;
  regimeDirection?: RegimeDirection;
  microstructure?: MicrostructureFeatures | null;
  /** Optional measured family correlation matrix (symmetric, -1..1). */
  correlations?: Partial<Record<`${FeatureFamily}:${FeatureFamily}`, number>>;
  config?: VetoConfig;
  /** Correlation penalty scale, default 0.5. */
  correlationPenaltyScale?: number;
};

const pairKey = (a: FeatureFamily, b: FeatureFamily): `${FeatureFamily}:${FeatureFamily}` =>
  `${a < b ? a : b}:${a < b ? b : a}`;

/**
 * Evidence independence: price-driven families are assumed correlated even
 * when no empirical matrix is supplied (conservative default rho = 0.7).
 * Two families with rho > 0.5 are not counted as two independent confirmations.
 */
export function independenceDiscount(
  a: FeatureFamily,
  b: FeatureFamily,
  measured?: number,
): number {
  const rho = measured !== undefined && finite(measured)
    ? clamp(Math.abs(measured), 0, 1)
    : PRICE_DRIVEN_FAMILIES.includes(a) && PRICE_DRIVEN_FAMILIES.includes(b) ? 0.7 : 0;
  return rho > 0.5 ? (rho - 0.5) * 0.8 : 0;
}

export function scoreV3(input: ScoreV3Input): ScoreDecomposition {
  const cfg = input.config ?? DEFAULT_VETO_CONFIG;
  const scale = input.correlationPenaltyScale ?? 0.5;
  const weights = REGIME_WEIGHTS[input.regime] ?? REGIME_WEIGHTS.UNCERTAIN;
  const eligible = REGIME_ELIGIBILITY[input.regime];
  const byFamily = new Map(input.evidence.map((e) => [e.family, e]));
  const vetoes: string[] = [];
  const correlatedPairs: ScoreDecomposition["correlatedPairs"] = [];
  const observed = input.evidence.filter((e) => e.provenance === "MEASURED" && finite(e.value));

  // Correlated-feature penalty: discount aligned evidence from correlated families.
  const discountByFamily = new Map<FeatureFamily, number>();
  for (let i = 0; i < observed.length; i++) {
    for (let j = i + 1; j < observed.length; j++) {
      const a = observed[i], b = observed[j];
      const key = pairKey(a.family, b.family);
      const discount = independenceDiscount(a.family, b.family, input.correlations?.[key]);
      if (discount <= 0) continue;
      correlatedPairs.push({ a: a.family, b: b.family, correlation: input.correlations?.[key] ?? 0.7, discount });
      if (a.value! * b.value! > 0) {
        // Only duplicate (same-sign) evidence is penalised; opposing evidence is informative disagreement.
        discountByFamily.set(a.family, (discountByFamily.get(a.family) ?? 0) + discount);
        discountByFamily.set(b.family, (discountByFamily.get(b.family) ?? 0) + discount);
      }
    }
  }

  const totalWeight = FEATURE_FAMILIES.reduce((a, f) => a + weights[f], 0) || 100;
  let measuredWeight = 0;
  let rawSigned = 0;
  let adjustedSigned = 0;
  let rawEvidence = 0;
  let adjustedEvidence = 0;
  let independencePenalty = 0;
  const families: ScoreDecomposition["families"] = [];

  for (const family of FEATURE_FAMILIES) {
    const e = byFamily.get(family);
    const weight = weights[family];
    const value = e?.provenance === "MEASURED" && finite(e.value) ? clamp(e.value!, -1, 1) : null;
    const provenance: FamilyEvidence["provenance"] = e?.provenance ?? "MISSING";
    if (value !== null) measuredWeight += weight;
    const rawDiscount = value !== null ? Math.min(0.7, (discountByFamily.get(family) ?? 0) * scale) : 0;
    const effectiveWeight = weight * (1 - rawDiscount);
    const contribution = value !== null ? effectiveWeight * value : 0;
    rawSigned += weight * (value ?? 0);
    adjustedSigned += contribution;
    rawEvidence += Math.abs(weight * (value ?? 0));
    adjustedEvidence += Math.abs(contribution);
    independencePenalty += weight * Math.abs(value ?? 0) * rawDiscount;
    families.push({
      family, value, weight, effectiveWeight: Number(effectiveWeight.toFixed(3)),
      contribution: Number(contribution.toFixed(3)), provenance,
      detail: e?.detail ?? "No data supplied by venue",
    });
  }

  const measuredPct = (measuredWeight / totalWeight) * 100;
  // Missing/stale evidence reduces both score and confidence. It never adds a
  // neutral 0.5*weight as the legacy score did. Correlated evidence is scored
  // with its effective (discounted) weight so it cannot claim duplicate weight.
  const qualityPenalty = Math.max(0, (1 - measuredWeight / totalWeight) * 100);
  const signedStrength = adjustedEvidence > 0 ? Math.abs(adjustedSigned) / adjustedEvidence : 0;
  const rawScore = clamp((Math.abs(rawSigned) / totalWeight) * 100 * (measuredWeight / totalWeight), 0, 100);
  const score = clamp((Math.abs(adjustedSigned) / totalWeight) * 100 * (measuredWeight / totalWeight), 0, 100);
  const direction: ScoreDecomposition["direction"] = score < 10 ? "NEUTRAL" : adjustedSigned > 0 ? "LONG" : "SHORT";
  const confidence = clamp(score / 100 * (0.5 + 0.5 * signedStrength) * (measuredWeight / totalWeight), 0, 1);

  // Hard vetoes
  if (cfg.vetoStaleData && input.microstructure) {
    const stale = input.microstructure.quality.staleFamilies;
    if (stale.length) vetoes.push(`Stale microstructure: ${stale.join(", ")}`);
    const bad: QualityStatus[] = ["INCONSISTENT", "INVALID"];
    for (const [name, obs] of [
      ["openInterest", input.microstructure.openInterest?.observation],
      ["takerFlow", input.microstructure.takerFlow?.observation],
      ["cvd", input.microstructure.cvd?.observation],
      ["basis", input.microstructure.basis?.observation],
      ["funding", input.microstructure.funding?.observation],
      ["liquidationStress", input.microstructure.liquidations?.observation],
    ] as const) {
      if (obs && bad.includes(obs.status)) vetoes.push(`${name}: ${obs.status}${obs.reason ? ` (${obs.reason})` : ""}`);
    }
  }
  if (cfg.vetoCascade && input.microstructure?.liquidations?.cascadeState === "CASCADE") {
    vetoes.push("Liquidation cascade active");
  }
  if (cfg.maxBasisDivergenceBps !== null && input.microstructure?.basis?.basisDivergenceBps !== null
    && input.microstructure?.basis?.basisDivergenceBps !== undefined
    && Math.abs(input.microstructure.basis.basisDivergenceBps) > cfg.maxBasisDivergenceBps) {
    vetoes.push(`Basis divergence ${input.microstructure.basis.basisDivergenceBps.toFixed(1)}bps exceeds ${cfg.maxBasisDivergenceBps}bps`);
  }
  if (measuredPct < cfg.minMeasuredWeightPct) vetoes.push(`Only ${measuredPct.toFixed(0)}% of regime family weight is measured (min ${cfg.minMeasuredWeightPct}%)`);
  if (input.regime === "UNCERTAIN") vetoes.push("Regime uncertain: strategy ineligible");
  if (cfg.minScore !== null && score < cfg.minScore) vetoes.push(`V3 score ${score.toFixed(1)} below ${cfg.minScore}`);
  if (!eligible.allowLong && direction === "LONG") vetoes.push(`LONG disallowed in ${input.regime}`);
  if (!eligible.allowShort && direction === "SHORT") vetoes.push(`SHORT disallowed in ${input.regime}`);
  if (input.regimeDirection !== undefined && input.regimeDirection !== "NEUTRAL"
    && ((direction === "LONG" && input.regimeDirection === "BEAR") || (direction === "SHORT" && input.regimeDirection === "BULL"))) {
    vetoes.push(`Evidence opposes ${input.regimeDirection} regime direction`);
  }

  return {
    score: Number(score.toFixed(2)),
    direction,
    confidence: Number(confidence.toFixed(4)),
    scoreAdjustedBasis: true,
    rawEvidence: Number(rawEvidence.toFixed(3)),
    rawSignedEvidence: Number(rawSigned.toFixed(3)),
    adjustedSignedEvidence: Number(adjustedSigned.toFixed(3)),
    rawScore: Number(rawScore.toFixed(2)),
    independencePenalty: Number(independencePenalty.toFixed(3)),
    qualityPenalty: Number(qualityPenalty.toFixed(3)),
    families,
    correlatedPairs,
    vetoes,
    regime: input.regime,
  };
}
