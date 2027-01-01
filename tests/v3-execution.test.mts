/** V3 venue fees, dynamic execution, funding projections and blended net R:R. */
import "./env.mts";
import { suite, near } from "./v3-helpers.mts";
import { classifyOrder, feeFor, isTakerOrder, fallbackSchedule, type VenueFeeSchedule } from "../src/lib/v3/fees";
import { quoteExecutionLeg, walkBook, liquidityTier, roundTripExecutionQuote } from "../src/lib/v3/executionV3";
import { projectFunding, settlementTimes, FUNDING_SCHEDULES, type FundingRateObservation } from "../src/lib/v3/fundingV3";
import { blendedExpectedNetR, evaluatePath, DEFAULT_PROBABILITIES } from "../src/lib/v3/blendedRR";
import { makeLiveCostQuote, isLiveCostQuote } from "../src/lib/engine/liveCosting";
import { DEFAULT_SETTINGS } from "../src/lib/config";

const t = suite("V3 execution, fees, funding and blended R:R");

// Fee classification
t.check("non-crossing resting limit is passive", classifyOrder({ rawType: "LIMIT", crossesSpread: false }).classification === "PASSIVE_RESTING_LIMIT");
t.check("marketable limit is taker, not maker", classifyOrder({ rawType: "LIMIT", crossesSpread: true }).classification === "MARKETABLE_LIMIT" && isTakerOrder("MARKETABLE_LIMIT"));
t.check("market, stop-market and stop-limit classified", classifyOrder({ rawType: "MARKET" }).classification === "MARKET"
  && classifyOrder({ rawType: "STOP_MARKET" }).classification === "STOP_MARKET"
  && classifyOrder({ rawType: "STOP_LIMIT", crossesSpread: false }).classification === "STOP_LIMIT");
t.check("reduce-only market exit classified", classifyOrder({ rawType: "MARKET", reduceOnly: true }).classification === "REDUCE_ONLY_EXIT");

const schedule: VenueFeeSchedule = {
  exchange: "BINANCE",
  defaultTier: { tierId: "VIP0", makerPct: 0.02, takerPct: 0.06, effectiveDateMs: Date.UTC(2025, 0, 1), source: "BINANCE_FEE_SCHEDULE" },
  tiers: {
    VIP3: { tierId: "VIP3", makerPct: 0.01, takerPct: 0.036, effectiveDateMs: Date.UTC(2025, 0, 1), source: "BINANCE_FEE_SCHEDULE", byInstrument: { BTCUSDT: { makerPct: 0.005, takerPct: 0.02 } } },
  },
};
const maker = feeFor(schedule, { exchange: "BINANCE", instrumentId: "BTCUSDT", classification: "PASSIVE_RESTING_LIMIT", tierId: "VIP3" });
const taker = feeFor(schedule, { exchange: "BINANCE", instrumentId: "BTCUSDT", classification: "MARKETABLE_LIMIT", tierId: "VIP3" });
t.check("venue + tier + instrument fee resolution", near(maker.ratePct, 0.005) && near(taker.ratePct, 0.02) && maker.provenance === "ACTUAL");
const unknownTier = feeFor(schedule, { exchange: "BINANCE", instrumentId: "BTCUSDT", classification: "PASSIVE_RESTING_LIMIT", tierId: "UNKNOWN_TIER" });
t.check("unknown tier degrades to conservative taker, never maker", near(unknownTier.ratePct, 0.06) && unknownTier.provenance === "CONSERVATIVE_TAKER");
const rejected = feeFor(schedule, { exchange: "BINANCE", instrumentId: "BTCUSDT", classification: "MARKET", tierId: "MISSING", rejectUnknown: true });
t.check("rejectUnknown refuses quote when tier unknown", rejected.provenance === "REJECTED");
t.check("missing venue schedule uses conservative fallback", feeFor(undefined, { exchange: "BYBIT", instrumentId: "ETHUSDT", classification: "PASSIVE_RESTING_LIMIT" }).provenance === "CONSERVATIVE_TAKER");

// Dynamic execution
const book = {
  exchange: "BINANCE" as const, instrumentId: "BTCUSDT", observationMs: 1_000_000,
  bids: [{ price: 99.9, size: 100 }, { price: 99.8, size: 150 }],
  asks: [{ price: 100.1, size: 100 }, { price: 100.3, size: 200 }, { price: 100.8, size: 500 }],
};
const walked = walkBook(book.asks, 20_000);
t.check("multi-level walk fills across levels with VWAP", walked.filledUsd === 20_000 && walked.vwap! > 100.1 && walked.consumedLevels === 2, walked);
t.check("liquidity tiers", liquidityTier(1_000_000) === "DEEP" && liquidityTier(30_000) === "THIN" && liquidityTier(null) === "UNKNOWN");
const small = quoteExecutionLeg({ exchange: "BINANCE", instrumentId: "BTCUSDT", side: "BUY", notionalUsd: 2_000, referencePrice: 100, rawType: "MARKET", book, spreadPct: 0.2, volatilityPct: 0.5, atMs: 1_000_000, feeSchedule: schedule, feeTierId: "VIP3" });
const large = quoteExecutionLeg({ exchange: "BINANCE", instrumentId: "BTCUSDT", side: "BUY", notionalUsd: 60_000, referencePrice: 100, rawType: "MARKET", book, spreadPct: 0.2, volatilityPct: 2.0, atMs: 1_000_000, feeSchedule: schedule, feeTierId: "VIP3" });
t.check("dynamic slippage grows with notional, depth and volatility", large.slippagePct > small.slippagePct, { small: small.slippagePct, large: large.slippagePct });
t.check("large order relative to book triggers expected partial fill", large.expectedFillFraction < 1 && large.participationRate! > small.participationRate!, large);
t.check("observed book provenance and warnings", small.provenance === "OBSERVED_BOOK" && large.warnings.length > 0);
const staleBook = quoteExecutionLeg({ exchange: "BINANCE", instrumentId: "BTCUSDT", side: "BUY", notionalUsd: 2_000, referencePrice: 100, rawType: "MARKET", book, atMs: 1_000_000 + 120_000 });
t.check("stale book is not used as observed", staleBook.provenance === "FALLBACK" && staleBook.warnings.some((w) => w.includes("stale")));
const stopLeg = quoteExecutionLeg({ exchange: "BINANCE", instrumentId: "BTCUSDT", side: "SELL", notionalUsd: 5_000, referencePrice: 100, rawType: "STOP_MARKET", book, spreadPct: 0.2, volatilityPct: 1.5, atMs: 1_000_000, exitUrgency: "PANIC", feeSchedule: schedule, feeTierId: "VIP3" });
t.check("stop-market includes gap risk and panic urgency", stopLeg.stopGapPct > 0 && stopLeg.slippagePct > small.slippagePct, stopLeg);
const rt = roundTripExecutionQuote(small, stopLeg, 0.02);
t.check("round-trip quote components sum to total", near(rt.totalPct, rt.feePct + rt.slippagePct + rt.fundingPct) && near(rt.feePct, rt.entryFeePct + rt.exitFeePct));

// Funding settlement schedules
const from = Date.UTC(2027, 0, 1, 1);
const to = from + 17 * 3_600_000;
t.check("venue schedule resolves settlements", settlementTimes(FUNDING_SCHEDULES.BINANCE, from, to).length === 2, settlementTimes(FUNDING_SCHEDULES.BINANCE, from, to));
const observations: FundingRateObservation[] = [
  { rate: 0.0001, timestampMs: from - 8 * 3_600_000, exchange: "BINANCE", instrumentId: "BTCUSDT", kind: "ACTUAL", source: "REST" },
];
const projected = projectFunding({ exchange: "BINANCE", instrumentId: "BTCUSDT", direction: "LONG", fromMs: from, toMs: to, observations, maxUncertainWindows: 0 });
t.check("first window uses actual, second uses stress fallback", projected.observedWindows === 1 && projected.fallbackWindows === 1 && projected.kind === "FALLBACK", projected);
t.check("fallback is never labelled actual", projected.breakdown[1].kind === "FALLBACK" && projected.rejectReasons.length > 0);
t.check("actual long funding cost is a payment", near(projected.breakdown[0].costPct, 0.01));
const shortProjected = projectFunding({ exchange: "BINANCE", instrumentId: "BTCUSDT", direction: "SHORT", fromMs: from, toMs: to, observations, maxUncertainWindows: 1 });
t.check("short receives rebate on positive funding", shortProjected.breakdown[0].costPct < 0 && shortProjected.rejectReasons.length === 0);
const predicted = new Map<number, number>([[settlementTimes(FUNDING_SCHEDULES.BINANCE, from, to)[1], 0.0003]]);
const hybrid = projectFunding({ exchange: "BINANCE", instrumentId: "BTCUSDT", direction: "LONG", fromMs: from, toMs: to, observations, predicted, maxUncertainWindows: 0 });
t.check("predicted funding is classified ESTIMATED and complete", hybrid.kind === "ESTIMATED" && hybrid.fallbackWindows === 0 && hybrid.rejectReasons.length === 0);
const unknownVenue = projectFunding({ exchange: "CUSTOM_VENUE", instrumentId: "X", direction: "LONG", fromMs: from, toMs: to, observations: [] });
t.check("unknown venue schedule blocks approval", unknownVenue.settlementSchedule.source === "FALLBACK_8H_SCHEDULE" && unknownVenue.rejectReasons.length > 0);

// Live costing compatibility with V3 inputs
const legacyQuote = makeLiveCostQuote(DEFAULT_SETTINGS, { exchange: "BINANCE" });
t.check("legacy live quote remains valid", isLiveCostQuote(legacyQuote) && near(legacyQuote.fundingPct, DEFAULT_SETTINGS.fundingReservePct));
const v3Quote = makeLiveCostQuote(DEFAULT_SETTINGS, {
  exchange: "BINANCE", fundingProjection: projected,
  v3Legs: { entryFeePct: 0.02, exitFeePct: 0.06, entrySlippagePct: 0.03, exitSlippagePct: 0.08 },
});
t.check("V3 live quote preserves ExecutionCostQuote schema", isLiveCostQuote(v3Quote) && near(v3Quote.entryFeePct, 0.02) && near(v3Quote.fundingPct, projected.costPct));

// Blended expected net R:R
const base = {
  direction: "LONG" as const, entry: 100, stop: 96, tp: [104, 108, 112] as [number, number, number],
  quantity: 10, entryFeePct: 0.06, exitFeePct: 0.06, entrySlippagePct: 0.03, exitSlippagePct: 0.05,
  fundingPct: 0.02, probabilities: DEFAULT_PROBABILITIES,
};
const blended = blendedExpectedNetR(base);
t.check("blended result exposes gross/net R, loss R and cost breakdown", blended.grossExpectedR > blended.netExpectedR && blended.expectedLossR > 0 && blended.blendedNetRR !== null && blended.totalCostsCash > 0);
t.check("all target path has highest net R", blended.scenarios.find((s) => s.scenario === "ALL_TARGETS")!.netR > blended.scenarios.find((s) => s.scenario === "STOP_GAP")!.netR);
const zeroCost = blendedExpectedNetR({ ...base, entryFeePct: 0, exitFeePct: 0, entrySlippagePct: 0, exitSlippagePct: 0, fundingPct: 0, stopGapPct: 0 });
t.check("costs reduce expected net R relative to frictionless case", blended.netExpectedR < zeroCost.netExpectedR);
const takerHeavy = blendedExpectedNetR({ ...base, entryFeePct: 0.06, exitFeePct: 0.06, entrySlippagePct: 0.2, exitSlippagePct: 0.25 });
t.check("taker-heavy execution degrades blended R:R", (takerHeavy.blendedNetRR ?? 0) < (blended.blendedNetRR ?? 0));
const partial = blendedExpectedNetR({ ...base, entryFillFraction: 0.5, targetFillFractions: [0.5, 0.5, 0.5], probabilities: { PARTIAL_ENTRY: 1 } });
t.check("partial entry and target fills accounted", partial.scenarios.some((s) => s.scenario === "PARTIAL_ENTRY") && partial.netExpectedR < blended.netExpectedR);
const tp1Only = evaluatePath(base, { tpHit: 1, residualExitPrice: base.entry });
t.check("TP1-only path retains 50% residual position", near(tp1Only.residualQuantity, 5));
const stopAfterPartial = evaluatePath(base, { tpHit: 1, residualExitPrice: base.stop });
t.check("stop after TP1 is modelled distinctly", stopAfterPartial.residualQuantity > 0 && stopAfterPartial.netR !== evaluatePath(base, { tpHit: 0, residualExitPrice: base.stop }).netR);
const gap = evaluatePath(base, { tpHit: 0, residualExitPrice: 95 });
t.check("stop gap loses more than clean stop", gap.netR < evaluatePath(base, { tpHit: 0, residualExitPrice: base.stop }).netR);
const missingFunding = blendedExpectedNetR({ ...base, fundingKind: "FALLBACK", fundingRejectReasons: ["2 settlements unknown"] });
t.check("missing funding fallback can veto approval", missingFunding.vetoes.length > 0);
t.check("exit fractions must sum to 1", blendedExpectedNetR({ ...base, exitFractions: [0.5, 0.5, 0.5] }).vetoes.length > 0);
t.check("TP3-only attractive R:R does not guarantee blended pass", blendedExpectedNetR({ ...base, probabilities: { ALL_TARGETS: 0.05, STOP_GAP: 0.85, TIME_EXIT: 0.1 } }).netExpectedR < 0);
t.check("fallback fee schedule helper", fallbackSchedule("OKX").defaultTier.takerPct === 0.06);

t.done();
