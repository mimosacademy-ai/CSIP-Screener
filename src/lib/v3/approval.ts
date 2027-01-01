/**
 * Unified V3 approval gates (P0 §2–6).
 *
 * Both the live-readiness pipeline and the event-driven portfolio replay call
 * this same function so replay cannot bypass any gate. Pure apart from the
 * injected kill-switch store; no exchange orders are ever sent.
 */
import { DEFAULT_FRESHNESS, type MicrostructureFeatures, type VenuePin } from "./types";
import { checkVenueConsistency, type SourcedValue } from "./venue";
import { checkTimeframe, type TimeframeMode } from "./timeframePolicy";
import { classifyRegime, REGIME_ELIGIBILITY, type RegimeEvidence, type RegimeResult } from "./regimeV3";
import { scoreV3, type FamilyEvidence, type ScoreDecomposition, type VetoConfig } from "./featureScore";
import { quoteExecutionLeg, roundTripExecutionQuote, type ExecutionLegInput } from "./executionV3";
import { projectFunding, type FundingProjection, type FundingRateObservation } from "./fundingV3";
import { blendedExpectedNetR, type BlendedInput, type BlendedResult } from "./blendedRR";
import { decidePortfolioRisk, type PortfolioRiskConfig, type RiskCandidate, type RiskVeto } from "./portfolioRisk";

export type ApprovalVeto = { gate: string; reason: string };

export type ApprovalInput = {
  atMs: number;
  mode: TimeframeMode;
  timeframe: string;
  allowM15Research?: boolean;
  pin: VenuePin;
  sources: readonly SourcedValue<unknown>[];
  microstructure: MicrostructureFeatures | null;
  regimeEvidence: RegimeEvidence;
  previousRegime?: RegimeResult | null;
  familyEvidence: readonly FamilyEvidence[];
  scoreConfig?: VetoConfig;
  entryLeg: ExecutionLegInput;
  exitLeg: ExecutionLegInput;
  funding: {
    observations: readonly FundingRateObservation[];
    predicted?: ReadonlyMap<number, number>;
    expectedExitMs: number;
    maxUncertainWindows?: number;
  };
  blended: Omit<BlendedInput, "entryFeePct" | "exitFeePct" | "entrySlippagePct" | "exitSlippagePct" | "fundingPct" | "fundingKind">;
  minBlendedNetRR: number;
  risk: {
    config: PortfolioRiskConfig;
    candidate: RiskCandidate;
    positions: Parameters<typeof decidePortfolioRisk>[0]["positions"];
    reservations: RiskCandidate[];
    markInput: Parameters<typeof decidePortfolioRisk>[0]["markInput"];
    killSwitchStore: Parameters<typeof decidePortfolioRisk>[0]["killSwitchStore"];
    series?: Parameters<typeof decidePortfolioRisk>[0]["series"];
    factors?: Parameters<typeof decidePortfolioRisk>[0]["factors"];
  };
};

export type ApprovalStatus = "APPROVED" | "REJECTED" | "UNKNOWN";

export type ApprovalResult = {
  /** True only when every gate passes; UNKNOWN is never approved. */
  approved: boolean;
  status: ApprovalStatus;
  /** Mandatory risk inputs that were missing or malformed; non-empty implies UNKNOWN. */
  missingInputs: string[];
  vetoes: ApprovalVeto[];
  timeframeCheck: ReturnType<typeof checkTimeframe>;
  venueAlarms: string[];
  regime: RegimeResult;
  score: ScoreDecomposition;
  funding: FundingProjection;
  entryExecution: ReturnType<typeof quoteExecutionLeg>;
  exitExecution: ReturnType<typeof quoteExecutionLeg>;
  cost: ReturnType<typeof roundTripExecutionQuote>;
  blended: BlendedResult;
  riskVetoes: RiskVeto[];
  killSwitchActive: boolean;
};

export async function evaluateApproval(input: ApprovalInput): Promise<ApprovalResult> {
  const vetoes: ApprovalVeto[] = [];
  const tf = checkTimeframe(input.timeframe, input.mode, { allowM15Research: input.allowM15Research });
  if (!tf.allowed) vetoes.push({ gate: "TIMEFRAME", reason: tf.reason });

  const venueAlarms = checkVenueConsistency(input.pin, input.sources, {
    atMs: input.atMs,
    freshness: DEFAULT_FRESHNESS,
    missingFamilies: input.microstructure?.quality.missingFamilies,
  });
  // MISSING_MICROSTRUCTURE is an operational alarm and is already penalised in
  // the score's measured-weight/veto logic; other alarms are hard venue vetoes.
  for (const alarm of venueAlarms) {
    if (alarm !== "MISSING_MICROSTRUCTURE") vetoes.push({ gate: "VENUE", reason: alarm });
  }

  const regime = classifyRegime(input.atMs, input.regimeEvidence, {
    microstructure: input.microstructure, previous: input.previousRegime,
  });
  if (regime.regime === "UNCERTAIN") vetoes.push({ gate: "REGIME", reason: "Regime uncertain; insufficient independent evidence" });

  const score = scoreV3({
    evidence: input.familyEvidence,
    regime: regime.regime,
    regimeDirection: regime.direction,
    microstructure: input.microstructure,
    config: input.scoreConfig,
  });
  for (const reason of score.vetoes) vetoes.push({ gate: "SCORE", reason });
  if (score.direction !== input.blended.direction) {
    vetoes.push({ gate: "SCORE", reason: `Adjusted evidence supports ${score.direction}, not ${input.blended.direction}` });
  }

  // Cost & funding must be based on the exact pinned venue and instrument.
  const entryExecution = quoteExecutionLeg({ ...input.entryLeg, exchange: input.pin.exchange, instrumentId: input.pin.instrumentId, atMs: input.atMs });
  const exitExecution = quoteExecutionLeg({ ...input.exitLeg, exchange: input.pin.exchange, instrumentId: input.pin.instrumentId, atMs: input.atMs });
  const funding = projectFunding({
    exchange: input.pin.exchange,
    instrumentId: input.pin.instrumentId,
    direction: input.blended.direction,
    fromMs: input.atMs,
    toMs: input.funding.expectedExitMs,
    observations: input.funding.observations,
    predicted: input.funding.predicted,
    maxUncertainWindows: input.funding.maxUncertainWindows,
  });
  for (const reason of funding.rejectReasons) vetoes.push({ gate: "FUNDING", reason });

  const cost = roundTripExecutionQuote(entryExecution, exitExecution, funding.costPct);
  const blended = blendedExpectedNetR({
    ...input.blended,
    entryFeePct: entryExecution.fee.ratePct,
    exitFeePct: exitExecution.fee.ratePct,
    entrySlippagePct: entryExecution.slippagePct,
    exitSlippagePct: exitExecution.slippagePct,
    fundingPct: funding.costPct,
    fundingKind: funding.kind,
    fundingRejectReasons: funding.rejectReasons,
  });
  for (const reason of blended.vetoes) vetoes.push({ gate: "BLENDED_RR", reason });
  if (blended.blendedNetRR === null || blended.blendedNetRR < input.minBlendedNetRR || blended.netExpectedR <= 0) {
    vetoes.push({ gate: "BLENDED_RR", reason: `Blended net R:R ${blended.blendedNetRR ?? "none"} below ${input.minBlendedNetRR} or non-positive expectancy ${blended.netExpectedR}` });
  }

  const eligible = REGIME_ELIGIBILITY[regime.regime];
  const directionOk = input.blended.direction === "LONG" ? eligible.allowLong : eligible.allowShort;
  if (!directionOk) vetoes.push({ gate: "REGIME", reason: `${input.blended.direction} disallowed in ${regime.regime}` });

  const risk = await decidePortfolioRisk({
    config: input.risk.config,
    candidate: input.risk.candidate,
    positions: input.risk.positions,
    reservations: input.risk.reservations,
    markInput: input.risk.markInput,
    killSwitchStore: input.risk.killSwitchStore,
    series: input.risk.series,
    factors: input.risk.factors,
    atMs: input.atMs,
  });
  for (const v of risk.vetoes.filter((x) => !x.pass)) {
    vetoes.push({ gate: "RISK", reason: `${v.rule}: measured ${v.measured}, threshold ${v.threshold}` });
  }
  if (risk.status === "UNKNOWN") {
    vetoes.push({
      gate: "RISK_DATA",
      reason: `Mandatory risk inputs unavailable or malformed; decision UNKNOWN (never actionable): ${risk.missingInputs.join("; ")}`,
    });
  }
  for (const w of risk.exposure.warnings) vetoes.push({ gate: "RISK_DATA", reason: w });

  const status: ApprovalStatus = risk.status === "UNKNOWN"
    ? "UNKNOWN"
    : vetoes.length === 0 ? "APPROVED" : "REJECTED";
  return {
    approved: status === "APPROVED",
    status,
    missingInputs: risk.missingInputs,
    vetoes,
    timeframeCheck: tf,
    venueAlarms,
    regime, score, funding, entryExecution, exitExecution, cost, blended,
    riskVetoes: risk.vetoes,
    killSwitchActive: risk.killSwitch.active,
  };
}
