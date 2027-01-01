/**
 * Blended expected net R:R approval model (V3 P0 §3.5).
 *
 * Replaces TP3-only R:R with position-weighted cash flows across TP1, TP2,
 * TP3, stop, stop-gap and time-exit scenarios. All fees, slippage, funding and
 * partial fills are charged to the relevant cash flow, never hidden in a
 * single round-trip percentage.
 */
import { clamp, finite } from "./types";
import type { FundingProjection } from "./fundingV3";

export const DEFAULT_EXIT_FRACTIONS = [0.5, 0.25, 0.25] as const;

export type ScenarioId =
  | "ALL_TARGETS" | "TP1_TP2_ONLY" | "TP1_ONLY" | "STOP_AFTER_TP1" | "STOP_AFTER_TP2"
  | "STOP_GAP" | "TIME_EXIT" | "PARTIAL_ENTRY";

export type ScenarioProbability = Partial<Record<ScenarioId, number>>;

export type BlendedInput = {
  direction: "LONG" | "SHORT";
  entry: number;
  stop: number;
  tp: [number, number, number];
  /** Starting position quantity in base units. */
  quantity: number;
  exitFractions?: readonly [number, number, number];
  /** Percent of notional, per leg. */
  entryFeePct: number;
  exitFeePct: number;
  entrySlippagePct: number;
  exitSlippagePct: number;
  /** Positive is a cost, negative a rebate, in percent of entry notional. */
  fundingPct: number;
  fundingKind?: FundingProjection["kind"] | "NONE";
  fundingRejectReasons?: string[];
  /** Adverse gap beyond the stop, as a percent of entry price. */
  stopGapPct?: number;
  /** Probability weights; normalised to sum to 1. Missing scenarios get 0. */
  probabilities?: ScenarioProbability;
  /** Fraction of the intended entry quantity actually filled. */
  entryFillFraction?: number;
  /** Fraction of each target exit that actually fills (conservative partial exits). */
  targetFillFractions?: readonly [number, number, number];
  /** Price used for a time exit when no target or stop was hit. */
  timeExitPrice?: number;
};

export type ScenarioOutcome = {
  scenario: ScenarioId;
  probability: number;
  tpHit: number;
  /** Cash PnL in quote currency, net of all costs. */
  netCash: number;
  /** Net result expressed in R units of the planned initial risk. */
  netR: number;
  /** Gross cash PnL before costs. */
  grossCash: number;
  entryFee: number;
  exitFees: number;
  entrySlippage: number;
  exitSlippage: number;
  funding: number;
  residualQuantity: number;
};

export type BlendedResult = {
  /** Probability-weighted gross R (before costs). */
  grossExpectedR: number;
  /** Probability-weighted net R (after fees, slippage, funding, gaps). */
  netExpectedR: number;
  /** Probability-weighted positive net R. */
  expectedWinR: number;
  /** Probability-weighted absolute negative net R. */
  expectedLossR: number;
  /** expectedWinR / expectedLossR; Infinity-like large value when no loss scenario exists. */
  blendedNetRR: number | null;
  plannedRiskCash: number;
  totalCostsCash: number;
  entryFeeCash: number;
  exitFeesCash: number;
  entrySlippageCash: number;
  exitSlippageCash: number;
  fundingCash: number;
  scenarios: ScenarioOutcome[];
  /** Non-empty when the trade must not be approved. */
  vetoes: string[];
  provenance: {
    fundingKind: BlendedInput["fundingKind"];
    exitFractions: readonly [number, number, number];
    entryFillFraction: number;
    targetFillFractions: readonly [number, number, number];
    stopGapPct: number;
  };
};

const signOf = (direction: "LONG" | "SHORT") => direction === "LONG" ? 1 : -1;

/**
 * Evaluate one specific outcome path. `tpHit` is the number of targets filled
 * before the remainder exits at `residualExitPrice` (or stop).
 */
export function evaluatePath(
  input: BlendedInput,
  opts: {
    tpHit: number;
    residualExitPrice: number;
    entryFillFraction?: number;
    targetFillFractions?: readonly [number, number, number];
    fundingPct?: number;
    scenario?: ScenarioId;
    probability?: number;
  },
): ScenarioOutcome {
  const sign = signOf(input.direction);
  const fractions = input.exitFractions ?? DEFAULT_EXIT_FRACTIONS;
  const fillFrac = opts.entryFillFraction ?? input.entryFillFraction ?? 1;
  const tpFracs = opts.targetFillFractions ?? input.targetFillFractions ?? [1, 1, 1];
  const filledQty = input.quantity * clamp(fillFrac, 0, 1);
  const entryPx = input.entry + sign * (input.entry * input.entrySlippagePct) / 100;
  const grossEntry = filledQty * input.entry;
  const entryFee = grossEntry * (input.entryFeePct / 100);
  const entrySlippage = filledQty * Math.abs(entryPx - input.entry);
  const funding = grossEntry * ((opts.fundingPct ?? input.fundingPct) / 100);

  let grossCash = 0;
  let exitFees = 0;
  let exitSlippage = 0;
  let residual = filledQty;
  for (let k = 0; k < Math.min(opts.tpHit, 3); k++) {
    const qty = filledQty * fractions[k] * clamp(tpFracs[k], 0, 1);
    const targetPx = input.tp[k];
    const exitPx = targetPx - sign * (targetPx * input.exitSlippagePct) / 100;
    grossCash += qty * sign * (targetPx - entryPx);
    exitFees += qty * exitPx * (input.exitFeePct / 100);
    exitSlippage += qty * Math.abs(targetPx - exitPx);
    residual -= qty;
  }
  residual = Math.max(0, residual);
  if (residual > 0) {
    const exitPx = opts.residualExitPrice - sign * (opts.residualExitPrice * input.exitSlippagePct) / 100;
    grossCash += residual * sign * (opts.residualExitPrice - entryPx);
    exitFees += residual * exitPx * (input.exitFeePct / 100);
    exitSlippage += residual * Math.abs(opts.residualExitPrice - exitPx);
  }
  const netCash = grossCash - entryFee - exitFees - entrySlippage - exitSlippage - funding;
  const plannedRiskCash = Math.abs(input.entry - input.stop) * input.quantity;
  return {
    scenario: opts.scenario ?? "TIME_EXIT",
    probability: opts.probability ?? 0,
    tpHit: opts.tpHit,
    netCash: Number(netCash.toFixed(6)),
    netR: plannedRiskCash > 0 ? Number((netCash / plannedRiskCash).toFixed(6)) : 0,
    grossCash: Number(grossCash.toFixed(6)),
    entryFee: Number(entryFee.toFixed(6)),
    exitFees: Number(exitFees.toFixed(6)),
    entrySlippage: Number(entrySlippage.toFixed(6)),
    exitSlippage: Number(exitSlippage.toFixed(6)),
    funding: Number(funding.toFixed(6)),
    residualQuantity: Number(residual.toFixed(8)),
  };
}

/** Default conservative scenario weights when the caller has no calibrated model. */
export const DEFAULT_PROBABILITIES: ScenarioProbability = {
  ALL_TARGETS: 0.15, TP1_TP2_ONLY: 0.15, TP1_ONLY: 0.15,
  STOP_AFTER_TP1: 0.2, STOP_AFTER_TP2: 0.1, STOP_GAP: 0.15, TIME_EXIT: 0.1,
};

export function blendedExpectedNetR(input: BlendedInput): BlendedResult {
  const sign = signOf(input.direction);
  const gap = clamp(input.stopGapPct ?? 0.1, 0, 25);
  const gapStop = input.stop - sign * (input.entry * gap) / 100;
  const timePx = input.timeExitPrice ?? input.entry;
  const weights = input.probabilities ?? DEFAULT_PROBABILITIES;
  const sum = Object.values(weights).reduce((a, b) => a + (b ?? 0), 0);
  const normalise = (s: ScenarioId) => sum > 0 ? (weights[s] ?? 0) / sum : 0;
  const base = { entryFeePct: input.entryFeePct, exitFeePct: input.exitFeePct, entrySlippagePct: input.entrySlippagePct, exitSlippagePct: input.exitSlippagePct, fundingPct: input.fundingPct, quantity: input.quantity, direction: input.direction, entry: input.entry, stop: input.stop, tp: input.tp, exitFractions: input.exitFractions, targetFillFractions: input.targetFillFractions };

  const paths: Array<{ scenario: ScenarioId; outcome: ScenarioOutcome }> = [
    { scenario: "ALL_TARGETS", outcome: evaluatePath({ ...base }, { tpHit: 3, residualExitPrice: input.tp[2], scenario: "ALL_TARGETS", probability: normalise("ALL_TARGETS") }) },
    { scenario: "TP1_TP2_ONLY", outcome: evaluatePath({ ...base }, { tpHit: 2, residualExitPrice: input.entry, scenario: "TP1_TP2_ONLY", probability: normalise("TP1_TP2_ONLY") }) },
    { scenario: "TP1_ONLY", outcome: evaluatePath({ ...base }, { tpHit: 1, residualExitPrice: input.entry, scenario: "TP1_ONLY", probability: normalise("TP1_ONLY") }) },
    { scenario: "STOP_AFTER_TP1", outcome: evaluatePath({ ...base }, { tpHit: 1, residualExitPrice: input.stop, scenario: "STOP_AFTER_TP1", probability: normalise("STOP_AFTER_TP1") }) },
    { scenario: "STOP_AFTER_TP2", outcome: evaluatePath({ ...base }, { tpHit: 2, residualExitPrice: input.stop, scenario: "STOP_AFTER_TP2", probability: normalise("STOP_AFTER_TP2") }) },
    { scenario: "STOP_GAP", outcome: evaluatePath({ ...base }, { tpHit: 0, residualExitPrice: gapStop, scenario: "STOP_GAP", probability: normalise("STOP_GAP") }) },
    { scenario: "TIME_EXIT", outcome: evaluatePath({ ...base }, { tpHit: 0, residualExitPrice: timePx, scenario: "TIME_EXIT", probability: normalise("TIME_EXIT") }) },
  ];
  // Partial-entry scenario shrinks both reward and risk; included only when weights supply it.
  if (normalise("PARTIAL_ENTRY") > 0) {
    const p = normalise("PARTIAL_ENTRY");
    paths.push({
      scenario: "PARTIAL_ENTRY",
      outcome: evaluatePath({ ...base }, { tpHit: 1, residualExitPrice: input.stop, entryFillFraction: input.entryFillFraction ?? 0.5, scenario: "PARTIAL_ENTRY", probability: p }),
    });
  }
  const scenarios = paths.map((p) => p.outcome);
  const weight = (s: ScenarioOutcome) => s.probability;
  const grossExpectedR = scenarios.reduce((a, s) => a + (s.grossCash / (Math.abs(input.entry - input.stop) * input.quantity || 1)) * weight(s), 0);
  const netExpectedR = scenarios.reduce((a, s) => a + s.netR * weight(s), 0);
  const expectedWinR = scenarios.filter((s) => s.netR > 0).reduce((a, s) => a + s.netR * weight(s), 0);
  const expectedLossR = scenarios.filter((s) => s.netR < 0).reduce((a, s) => a + (-s.netR) * weight(s), 0);
  const blendedNetRR = expectedLossR > 0 ? Number((expectedWinR / expectedLossR).toFixed(4)) : null;
  const totalCostsCash = scenarios.reduce((a, s) => a + (s.entryFee + s.exitFees + s.entrySlippage + s.exitSlippage + s.funding) * weight(s), 0);
  const vetoes: string[] = [];
  if (![input.entry, input.stop, ...input.tp, input.quantity].every(finite) || input.quantity <= 0) vetoes.push("Invalid position sizing or price levels");
  if (input.fundingKind === "FALLBACK" && (input.fundingRejectReasons?.length ?? 0) > 0) vetoes.push(...input.fundingRejectReasons!);
  const fractions = input.exitFractions ?? DEFAULT_EXIT_FRACTIONS;
  if (Math.abs(fractions.reduce((a, b) => a + b, 0) - 1) > 1e-6) vetoes.push("Exit fractions must sum to 1");

  return {
    grossExpectedR: Number(grossExpectedR.toFixed(6)),
    netExpectedR: Number(netExpectedR.toFixed(6)),
    expectedWinR: Number(expectedWinR.toFixed(6)),
    expectedLossR: Number(expectedLossR.toFixed(6)),
    blendedNetRR,
    plannedRiskCash: Number((Math.abs(input.entry - input.stop) * input.quantity).toFixed(6)),
    totalCostsCash: Number(totalCostsCash.toFixed(6)),
    entryFeeCash: Number(scenarios.reduce((a, s) => a + s.entryFee * weight(s), 0).toFixed(6)),
    exitFeesCash: Number(scenarios.reduce((a, s) => a + s.exitFees * weight(s), 0).toFixed(6)),
    entrySlippageCash: Number(scenarios.reduce((a, s) => a + s.entrySlippage * weight(s), 0).toFixed(6)),
    exitSlippageCash: Number(scenarios.reduce((a, s) => a + s.exitSlippage * weight(s), 0).toFixed(6)),
    fundingCash: Number(scenarios.reduce((a, s) => a + s.funding * weight(s), 0).toFixed(6)),
    scenarios,
    vetoes,
    provenance: {
      fundingKind: input.fundingKind ?? "NONE",
      exitFractions: fractions,
      entryFillFraction: input.entryFillFraction ?? 1,
      targetFillFractions: input.targetFillFractions ?? [1, 1, 1],
      stopGapPct: gap,
    },
  };
}
