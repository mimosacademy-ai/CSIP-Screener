/**
 * V3 regime classification with independent evidence, confidence,
 * hysteresis, transition detection and strategy eligibility (P0 §2.4).
 *
 * Regime names are descriptive states of the observed market, NOT validated
 * predictive signals. No predictive value is claimed without out-of-sample
 * evidence (see docs/v3/QUANT_VALIDATION_REPORT.md).
 */
import { clamp, finite, type MicrostructureFeatures } from "./types";

export type V3Regime = "TREND" | "CHOP" | "LOW_VOL_SQUEEZE" | "HIGH_VOL_PANIC" | "UNCERTAIN";
export type RegimeDirection = "BULL" | "BEAR" | "NEUTRAL";

export type RegimeEvidence = {
  trendPersistence: number | null;   // 0..1 directional efficiency
  directionalEfficiency: number | null; // |net move| / sum(|moves|)
  volatilityCompression: number | null; // 0..1 (high = compressed)
  volatilityExpansion: number | null;   // 0..1 (high = expanding)
  realisedVolPct: number | null;
  atrPercentile: number | null;      // 0..100
  volumeExpansion: number | null;
  oiBehaviour: number | null;        // -1..1
  takerImbalance: number | null;     // -1..1
  fundingBasisStress: number | null; // 0..1
  liquidationIntensity: number | null; // 0..1
};

export type RegimeResult = {
  regime: V3Regime;
  direction: RegimeDirection;
  confidence: number; // 0..1
  evidenceCount: number;
  requiredEvidence: number;
  transition: { from: V3Regime | null; to: V3Regime; atMs: number; confirmed: boolean } | null;
  hysteresisActive: boolean;
  scores: Record<V3Regime, number>;
  reasons: string[];
};

export type RegimeConfig = {
  minEvidence: number;
  minConfidence: number;
  /** Regime must hold for this many consecutive closed-candle evaluations before switching. */
  hysteresisBars: number;
  trendEfficiencyMin: number;
  trendPersistenceMin: number;
  squeezeAtrPercentileMax: number;
  panicAtrPercentileMin: number;
  panicLiquidationMin: number;
};

export const DEFAULT_REGIME_CONFIG: RegimeConfig = {
  minEvidence: 4,
  minConfidence: 0.55,
  hysteresisBars: 2,
  trendEfficiencyMin: 0.35,
  trendPersistenceMin: 0.55,
  squeezeAtrPercentileMax: 20,
  panicAtrPercentileMin: 90,
  panicLiquidationMin: 0.7,
};

/** Eligibility of each regime for production signal approval. */
export const REGIME_ELIGIBILITY: Record<V3Regime, { allowLong: boolean; allowShort: boolean; minScore: number | null }> = {
  TREND: { allowLong: true, allowShort: true, minScore: 70 },
  CHOP: { allowLong: false, allowShort: false, minScore: null },
  LOW_VOL_SQUEEZE: { allowLong: true, allowShort: true, minScore: 80 },
  HIGH_VOL_PANIC: { allowLong: false, allowShort: true, minScore: 85 },
  UNCERTAIN: { allowLong: false, allowShort: false, minScore: null },
};

/** Closed-candle only: every input price/volume series must end at or before `decisionMs`. */
export function assertClosedCandles(candles: readonly { closeTimeMs: number; inProgress?: boolean }[], decisionMs: number): void {
  for (const c of candles) {
    if (c.inProgress || c.closeTimeMs > decisionMs) {
      throw new Error(`Regime evaluation requires closed candles at or before ${decisionMs}; got ${c.closeTimeMs}`);
    }
  }
}

export function directionFromEvidence(e: RegimeEvidence): RegimeDirection {
  const votes = [e.trendPersistence, e.oiBehaviour, e.takerImbalance].filter(finite);
  if (!votes.length) return "NEUTRAL";
  const mean = votes.reduce((a, b) => a + b!, 0) / votes.length;
  return mean > 0.2 ? "BULL" : mean < -0.2 ? "BEAR" : "NEUTRAL";
}

/**
 * Classify regime from closed-candle features and microstructure. Missing
 * evidence lowers confidence and can force UNCERTAIN; it never defaults to
 * "calm range".
 */
export function classifyRegime(
  decisionMs: number,
  evidence: RegimeEvidence,
  opts: { config?: RegimeConfig; microstructure?: MicrostructureFeatures | null; previous?: RegimeResult | null } = {},
): RegimeResult {
  const cfg = opts.config ?? DEFAULT_REGIME_CONFIG;
  const present = Object.values(evidence).filter(finite);
  const evidenceCount = present.length;
  const reasons: string[] = [];
  const scores: Record<V3Regime, number> = { TREND: 0, CHOP: 0, LOW_VOL_SQUEEZE: 0, HIGH_VOL_PANIC: 0, UNCERTAIN: 0 };
  const add = (r: V3Regime, v: number, why: string) => {
    if (!finite(v)) return;
    scores[r] += clamp(v, -1, 1);
    reasons.push(`${r}: ${why} (${v.toFixed(2)})`);
  };

  const eff = evidence.directionalEfficiency ?? 0;
  const pers = evidence.trendPersistence ?? 0;
  const trendStrength = Math.min(eff, Math.max(0, pers));
  if (evidence.directionalEfficiency !== null && evidence.trendPersistence !== null) {
    add("TREND", trendStrength >= cfg.trendEfficiencyMin && pers >= cfg.trendPersistenceMin ? trendStrength : trendStrength * 0.4, "closed-candle efficiency and persistence");
  }
  const atr = evidence.atrPercentile;
  const volComp = evidence.volatilityCompression ?? 0;
  const volExp = evidence.volatilityExpansion ?? 0;
  if (atr !== null) {
    add("LOW_VOL_SQUEEZE", atr <= cfg.squeezeAtrPercentileMax ? 1 - atr / cfg.squeezeAtrPercentileMax : -0.5, "ATR percentile compression");
    add("HIGH_VOL_PANIC", atr >= cfg.panicAtrPercentileMin ? (atr - cfg.panicAtrPercentileMin) / (100 - cfg.panicAtrPercentileMin) : -0.5, "ATR percentile expansion");
  }
  if (evidence.volatilityCompression !== null) add("LOW_VOL_SQUEEZE", volComp, "volatility compression");
  if (evidence.volatilityExpansion !== null) add("HIGH_VOL_PANIC", volExp, "volatility expansion");
  if (evidence.volumeExpansion !== null) add("HIGH_VOL_PANIC", evidence.volumeExpansion * 0.5, "volume expansion");
  if (evidence.liquidationIntensity !== null) add("HIGH_VOL_PANIC", evidence.liquidationIntensity, "liquidation intensity");
  if (evidence.fundingBasisStress !== null) add("HIGH_VOL_PANIC", evidence.fundingBasisStress * 0.5, "funding/basis stress");
  if (evidence.takerImbalance !== null) add("TREND", Math.abs(evidence.takerImbalance) * 0.5, "taker-flow persistence");
  if (evidence.oiBehaviour !== null) add("TREND", Math.abs(evidence.oiBehaviour) * 0.25, "OI alignment");
  if (eff < cfg.trendEfficiencyMin && (atr === null || (atr > cfg.squeezeAtrPercentileMax && atr < cfg.panicAtrPercentileMin))) {
    add("CHOP", 1 - eff / Math.max(cfg.trendEfficiencyMin, 1e-6), "low directional efficiency in mid volatility");
  }

  const rawBest = (Object.keys(scores) as V3Regime[])
    .filter((r) => r !== "UNCERTAIN")
    .sort((a, b) => scores[b] - scores[a])[0];
  const totalPositive = (Object.values(scores) as number[]).reduce((a, b) => a + Math.max(0, b), 0);
  const separation = totalPositive > 0 ? scores[rawBest] / totalPositive : 0;
  const coverage = Math.min(1, evidenceCount / Math.max(1, cfg.minEvidence + 2));
  const missingMicro = opts.microstructure?.quality.missingFamilies ?? [];
  let confidence = clamp(separation * coverage * (0.6 + 0.4 * Math.min(1, evidenceCount / 8)), 0, 1);
  if (opts.microstructure?.quality.staleFamilies.length) confidence *= 0.7;

  // Panic requires liquidation intensity evidence; never infer it from price alone.
  if (rawBest === "HIGH_VOL_PANIC" && (evidence.liquidationIntensity ?? 0) < cfg.panicLiquidationMin && opts.microstructure?.liquidations?.observation.missing !== false) {
    confidence *= 0.6;
  }

  let regime: V3Regime = evidenceCount < cfg.minEvidence || confidence < cfg.minConfidence ? "UNCERTAIN" : rawBest;
  const direction = regime === "TREND" || regime === "LOW_VOL_SQUEEZE"
    ? directionFromEvidence(evidence)
    : "NEUTRAL";

  // Hysteresis: require consecutive closed-candle confirmations to switch out
  // of a stable regime, and allow immediate escape to UNCERTAIN on bad data.
  let hysteresisActive = false;
  const prev = opts.previous as (RegimeResult & { candidate?: V3Regime; streak?: number }) | null | undefined;
  let transition: RegimeResult["transition"] = null;
  let candidate: V3Regime | undefined;
  let streak: number | undefined;
  if (prev && regime !== prev.regime && regime !== "UNCERTAIN" && prev.regime !== "UNCERTAIN") {
    streak = prev.candidate === regime ? (prev.streak ?? 0) + 1 : 1;
    if (streak < cfg.hysteresisBars) {
      hysteresisActive = true;
      candidate = regime;
      regime = prev.regime;
    } else {
      transition = { from: prev.regime, to: regime, atMs: decisionMs, confirmed: true };
    }
  }
  const result: RegimeResult = {
    regime, direction, confidence: Number(confidence.toFixed(4)), evidenceCount,
    requiredEvidence: cfg.minEvidence,
    transition,
    hysteresisActive,
    scores: Object.fromEntries((Object.keys(scores) as V3Regime[]).map((k) => [k, Number(scores[k].toFixed(4))])) as Record<V3Regime, number>,
    reasons: [...reasons, ...(missingMicro.length ? [`Missing microstructure families: ${missingMicro.join(", ")}`] : [])],
    ...(candidate ? { candidate, streak } : {}),
  };
  return result;
}

/** Build evidence from closed price candles plus optional microstructure. */
export function regimeEvidenceFromCandles(
  candles: readonly { open: number; high: number; low: number; close: number; volume: number }[],
  atrPercentile: number | null,
  micro?: MicrostructureFeatures | null,
): RegimeEvidence {
  const n = candles.length;
  if (n < 3) return {
    trendPersistence: null, directionalEfficiency: null, volatilityCompression: null,
    volatilityExpansion: null, realisedVolPct: null, atrPercentile, volumeExpansion: null,
    oiBehaviour: null, takerImbalance: null, fundingBasisStress: null, liquidationIntensity: null,
  };
  const recent = candles.slice(-Math.min(20, n));
  const moves = recent.slice(1).map((c, i) => Math.log(c.close / recent[i].close));
  const net = Math.abs(Math.log(recent.at(-1)!.close / recent[0].close));
  const path = moves.reduce((a, m) => a + Math.abs(m), 0);
  const efficiency = path > 0 ? net / path : null;
  const upBars = moves.filter((m) => m > 0).length;
  const persistence = moves.length ? Math.abs(upBars / moves.length - 0.5) * 2 : null;
  const mean = moves.reduce((a, b) => a + b, 0) / moves.length;
  const variance = moves.reduce((a, b) => a + (b - mean) ** 2, 0) / moves.length;
  const realisedVolPct = Math.sqrt(variance) * 100;
  const firstHalf = moves.slice(0, Math.floor(moves.length / 2));
  const secondHalf = moves.slice(Math.floor(moves.length / 2));
  const sd = (xs: number[]) => xs.length > 1 ? Math.sqrt(xs.reduce((a, b) => a + (b - mean) ** 2, 0) / xs.length) : null;
  const sd1 = sd(firstHalf), sd2 = sd(secondHalf);
  const volatilityExpansion = sd1 !== null && sd2 !== null && sd1 > 0 ? clamp(sd2 / sd1 - 1, 0, 1) : null;
  const volatilityCompression = sd1 !== null && sd2 !== null && sd1 > 0 ? clamp(1 - sd2 / sd1, 0, 1) : null;
  const avgVol = candles.slice(0, -1).reduce((a, c) => a + c.volume, 0) / Math.max(1, n - 1);
  const volumeExpansion = avgVol > 0 ? clamp(recent.at(-1)!.volume / avgVol - 1, 0, 1) : null;
  const oiBehaviour = micro?.openInterest?.alignedChangePct != null ? clamp(micro.openInterest.alignedChangePct / 5, -1, 1) : null;
  const takerImbalance = micro?.takerFlow?.imbalance ?? null;
  const fundingBasisStress = micro?.basis?.basisDivergenceBps != null
    ? clamp(Math.abs(micro.basis.basisDivergenceBps) / 50, 0, 1)
    : null;
  const liquidationIntensity = micro?.liquidations?.abnormalPercentile != null
    ? clamp(micro.liquidations.abnormalPercentile / 100, 0, 1)
    : null;
  return {
    trendPersistence: persistence, directionalEfficiency: efficiency,
    volatilityCompression, volatilityExpansion, realisedVolPct, atrPercentile,
    volumeExpansion, oiBehaviour, takerImbalance, fundingBasisStress, liquidationIntensity,
  };
}
