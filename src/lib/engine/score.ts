/**
 * The rule score: six parts, 100 points. It measures how complete a setup is. It is
 * not a win probability, and it never overrides a gate or the risk manager.
 *
 * An input the exchange did not supply earns half of its points and is listed in
 * `missing`. The replay has no order book, spread or funding, so those inputs are
 * missing there; the live score of the same candle can differ by a few points.
 */
import type { AppSettings, Timeframe } from "@/lib/config";
import type { FeatureReading } from "@/lib/indicators/features";
import type { LegState } from "./confluence";
import { scoreV3, type FamilyEvidence, type ScoreDecomposition } from "@/lib/v3/featureScore";
import type { MicrostructureFeatures } from "@/lib/v3/types";

export type FrameSide = { tf: Timeframe; side: number; trend: number };

/** Live execution data. Every field is null when the exchange did not supply it. */
export type FlowInput = {
  spreadPct: number | null;
  /** (bids - asks) / (bids + asks) in USDT within 0.25% of the middle. */
  imbalance: number | null;
  /** The thinner side of the book within 0.25% of the middle, in USDT. */
  depthUsd: number | null;
  fundingRate: number | null;
  turnover24h: number | null;
};
export const NO_FLOW: FlowInput = { spreadPct: null, imbalance: null, depthUsd: null, fundingRate: null, turnover24h: null };

export type ScorePart = { key: string; label: string; weight: number; raw: number; weighted: number; detail: string };
export type ScoreResult = {
  score: number;
  parts: ScorePart[];
  missing: string[];
  /** Optional V3 explainable decomposition; absent for legacy callers. */
  v3?: ScoreDecomposition;
  /** Optional quality penalty applied when V3 microstructure is stale/inconsistent. */
  qualityPenaltyPct?: number;
};

export type ScoreInput = {
  leg: LegState;
  f: FeatureReading;
  frames: FrameSide[];
  flow: FlowInput;
  netRr: number | null;
  stopAtr: number | null;
  atrIdeal: boolean;
  atrOk: boolean;
  vmcOk: boolean;
  s: AppSettings;
  /** Optional V3 microstructure; when supplied, stale/inconsistent data reduces the score. */
  microstructure?: MicrostructureFeatures | null;
  /** Optional V3 family evidence + regime for the explainable decomposition. */
  v3?: { evidence: readonly FamilyEvidence[]; regime: ScoreDecomposition["regime"]; regimeDirection?: "BULL" | "BEAR" | "NEUTRAL" };
};

/** Each check gives a share of its part's points: true, false, a fraction, or null for "not supplied". */
type Check = [name: string, points: number, got: boolean | number | null];

export function scoreSetup({ leg, f, frames, flow, netRr, stopAtr, atrIdeal, atrOk, vmcOk, s, microstructure, v3 }: ScoreInput): ScoreResult {
  const sign = leg.direction === "LONG" ? 1 : -1;
  const missing: string[] = [];
  const parts: ScorePart[] = [];
  const add = (key: keyof AppSettings["scoreWeights"], label: string, checks: Check[]) => {
    let got = 0, total = 0;
    const yes: string[] = [], no: string[] = [];
    for (const [name, points, v] of checks) {
      total += points;
      if (v === null) { missing.push(name); got += points / 2; continue; }
      const share = Math.max(0, Math.min(1, Number(v)));
      got += points * share;
      (share >= 0.5 ? yes : no).push(name);
    }
    const raw = total ? (got / total) * 100 : 0;
    const weight = s.scoreWeights[key];
    parts.push({ key, label, weight, raw: Math.round(raw), weighted: (weight * raw) / 100, detail: [yes.length ? `Yes: ${yes.join(", ")}` : "", no.length ? `No: ${no.join(", ")}` : ""].filter(Boolean).join(". ") });
  };
  const mine = (x: number | null, limit = 0) => (x === null ? null : sign * x > limit);

  add("mtf", "Timeframe alignment", [
    ...frames.flatMap((h): Check[] => [
      [`${h.tf.toUpperCase()} side of EMA200`, 3, h.side === 0 ? null : h.side === sign],
      [`${h.tf.toUpperCase()} structure`, 2, h.trend === 0 ? null : h.trend === sign],
    ]),
    ["own side of EMA200", 3, leg.ema.side === sign],
    ["averages stacked", 2, f.emaStack === 0 ? 0.5 : f.emaStack === sign],
  ]);
  const half = f.rangePos === null ? null : sign > 0 ? f.rangePos <= 0.5 : f.rangePos >= 0.5;
  add("structure", "Structure and smart money", [
    ["sweep, break and displacement", 9, leg.smc.age !== null && leg.smc.trendAgrees],
    ["change of character", 3, leg.smc.choch],
    ["fair value gap", 3, leg.smc.fvg],
    [sign > 0 ? "entry in the discount half" : "entry in the premium half", 3, half],
    [sign > 0 ? "higher highs and lows" : "lower highs and lows", 2, f.swing === "UNKNOWN" ? null : f.swing === "MIXED" ? 0.5 : (f.swing === "HH_HL") === sign > 0],
  ]);
  add("momentum", "Momentum", [
    ["Cipher B trigger", 5, vmcOk ? (leg.vmc.trigger === "CROSS" ? 0.7 : 1) : 0],
    ["money flow", 2, leg.vmc.moneyFlow],
    ["MACD", 3, leg.macd.agrees ? (leg.macd.expanding ? 1 : 0.7) : 0],
    ["ASI", 2, leg.asi.agrees ? (leg.asi.rising ? 1 : 0.7) : 0],
    ["RSI with room", 3, f.rsi === null ? null : sign > 0 ? f.rsi < 70 : f.rsi > 30],
  ]);
  add("flow", "Volume and order flow", [
    ["volume above average", 5, f.relVolume === null ? null : Math.min(1, f.relVolume / 1.5)],
    ["volume on this side", 4, mine(f.volumeBalance)],
    ["order book on this side", 3, mine(flow.imbalance, -0.1)],
    ["funding not crowded", 3, flow.fundingRate === null ? null : sign * flow.fundingRate <= 0.0003],
  ]);
  const room = f.stretchAtr === null ? null : sign * f.stretchAtr;
  add("entry", "Entry quality", [
    ["not stretched from EMA20", 6, room === null ? null : room <= 1.5 ? 1 : room <= 2.5 ? 0.5 : 0],
    ["inside the Bollinger Bands", 4, f.bbPos === null ? null : sign > 0 ? f.bbPos <= 1 : f.bbPos >= 0],
    ["fresh signal", 5, leg.smc.age === null ? 0 : 1 - leg.smc.age / (s.confluence.smcWindowBars + 1)],
  ]);
  add("risk", "Risk and execution", [
    ["reward after costs", 5, netRr === null ? 0 : netRr / (s.minRiskReward * 1.25)],
    ["stop distance", 3, stopAtr === null ? 0 : stopAtr <= s.maxStopAtrMultiple ? 1 - Math.max(0, stopAtr - 1.5) / (2 * s.maxStopAtrMultiple) : 0],
    ["volatility", 3, atrIdeal ? 1 : atrOk ? 0.5 : 0],
    ["narrow spread", 2, flow.spreadPct === null ? null : flow.spreadPct <= s.maxSpreadPct / 2 ? 1 : flow.spreadPct <= s.maxSpreadPct ? 0.5 : 0],
    ["deep book", 2, flow.depthUsd === null ? null : flow.depthUsd / (2 * s.risk.minDepthUsd)],
  ]);
  let score = Math.round(parts.reduce((a, p) => a + p.weighted, 0));
  let qualityPenaltyPct: number | undefined;
  if (microstructure) {
    // Stale or inconsistent microstructure must not be silently treated as
    // neutral confirmation; discount the legacy score proportionally.
    const bad = microstructure.quality.staleFamilies.length
      + (["INCONSISTENT", "INVALID"].includes(microstructure.quality.worstStatus) ? 1 : 0);
    qualityPenaltyPct = bad > 0 ? Math.min(50, bad * 15) : 0;
    if (qualityPenaltyPct > 0) score = Math.round(score * (1 - qualityPenaltyPct / 100));
  }
  const decomposition = v3 ? scoreV3({
    evidence: v3.evidence, regime: v3.regime, regimeDirection: v3.regimeDirection,
    microstructure: microstructure ?? null,
  }) : undefined;
  return {
    score, parts, missing,
    ...(qualityPenaltyPct !== undefined ? { qualityPenaltyPct } : {}),
    ...(decomposition ? { v3: decomposition } : {}),
  };
}
