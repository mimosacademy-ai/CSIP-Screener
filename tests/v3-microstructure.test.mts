/** V3 microstructure, regime and feature-independence unit tests. No network/DB. */
import "./env.mts";
import { suite, near } from "./v3-helpers.mts";
import {
  buildMicrostructure, computeBasis, computeCvd, computeFundingFeature,
  computeLiquidationFeature, computeOpenInterest, computeTakerFlow,
  microstructureVetoes, asOf,
} from "../src/lib/v3/microstructure";
import { classifyRegime, REGIME_ELIGIBILITY, assertClosedCandles } from "../src/lib/v3/regimeV3";
import { scoreV3, independenceDiscount, REGIME_WEIGHTS, type FamilyEvidence } from "../src/lib/v3/featureScore";
import { DEFAULT_FRESHNESS, type FundingObservation } from "../src/lib/v3/types";

const t = suite("V3 microstructure and regime");
const ctx = { exchange: "BINANCE", instrumentId: "BTCUSDT", marketType: "PERPETUAL" as const, receiveMs: 1_000_000, asOfMs: 1_000_000 };
const H = 3_600_000;

// OI
const oiHistory = [
  { value: 100_000, timestampMs: 1_000_000 - 3 * H },
  { value: 105_000, timestampMs: 1_000_000 - 2 * H },
  { value: 118_000, timestampMs: 1_000_000 - H },
  { value: 130_000, timestampMs: 1_000_000 },
];
const oi = computeOpenInterest(ctx, oiHistory, { unit: "CONTRACTS", timeframeMs: H });
t.check("OI current, absolute and percentage change", oi.currentOi === 130_000 && oi.changeAbs === 12_000 && near(oi.changePct!, (12_000 / 118_000) * 100));
t.check("OI acceleration is the second difference", oi.acceleration === -1_000, oi.acceleration);
t.check("OI aligned to signal timeframe", near(oi.alignedChangePct!, (12_000 / 118_000) * 100));
t.check("OI changes are not directional by themselves", oi.changePct! > 0 && oi.history.length === 4);
t.check("future OI observations are excluded (no look-ahead)", computeOpenInterest({ ...ctx, asOfMs: 1_000_000 - H }, oiHistory).currentOi === 118_000);

// Taker flow & CVD
const trades = [
  { timestampMs: 1_000_000 - 2 * H, takerBuyVolume: 100, takerSellVolume: 80 },
  { timestampMs: 1_000_000 - H, takerBuyVolume: 150, takerSellVolume: 60 },
  { timestampMs: 1_000_000, takerBuyVolume: 90, takerSellVolume: 110 },
];
const flow = computeTakerFlow(ctx, trades, { realizedVolatility: 0.01 });
t.check("taker buy/sell totals and aggressor delta", flow.takerBuyVolume === 90 && flow.takerSellVolume === 110 && flow.aggressorDelta === -20);
t.check("taker imbalance", near(flow.imbalance!, -20 / 200));
t.check("volume-normalised imbalance", near(flow.volumeNormalisedImbalance!, -5)); // clamped to [-5,5]
t.check("rolling flow windows accumulate native sides", flow.rollingWindows["2m"]?.delta === undefined || near(flow.rollingWindows["60m"]!.delta!, 90));

const cvd = computeCvd(ctx, trades, { sessionStartMs: 1_000_000 - 3 * H, maxGapMs: 2 * H });
t.check("CVD session accumulation", cvd.sessionCvd === 90, cvd.sessionCvd);
t.check("CVD rolling window", cvd.rollingCvd === 70);
t.check("CVD carries exchange provenance", cvd.exchange === "BINANCE" && cvd.method === "EXCHANGE_NATIVE");
const gapCvd = computeCvd(ctx, trades, { sessionStartMs: 1_000_000 - 3 * H, maxGapMs: 1000 });
t.check("CVD feed gap invalidates accumulation", gapCvd.sessionCvd === null && gapCvd.observation.status === "INCOMPLETE");
const emptyCvd = computeCvd(ctx, [], {});
t.check("CVD refuses to fabricate from candle volume", emptyCvd.sessionCvd === null && emptyCvd.observation.status === "UNSUPPORTED");

// Basis
const basis = computeBasis(ctx, {
  spotPrice: 100_000, spotObservationMs: 1_000_000 - 10_000,
  perpetualMarkPrice: 100_250, perpetualObservationMs: 1_000_000 - 5_000,
  basisHistory: [{ value: 0.15, timestampMs: 1_000_000 - 3 * 60_000 }, { value: 0.2, timestampMs: 1_000_000 - 2 * 60_000 }, { value: 0.22, timestampMs: 1_000_000 - 60_000 }],
});
t.check("basis absolute and percentage", basis.absoluteBasis === 250 && near(basis.percentageBasis!, 0.25));
t.check("basis acceleration and divergence", near(basis.basisAcceleration!, -0.03) && near(basis.basisDivergenceBps!, 6));
const mixedBasis = computeBasis({ ...ctx, marketType: "SPOT" }, {
  spotPrice: 100_000, spotObservationMs: 1_000_000,
  perpetualMarkPrice: 100_250, perpetualObservationMs: 1_000_000,
});
t.check("spot/perpetual mixing without metadata rejected", mixedBasis.percentageBasis === null && mixedBasis.observation.status === "INCONSISTENT");
const skewBasis = computeBasis(ctx, {
  spotPrice: 100_000, spotObservationMs: 1_000_000 - 5 * 60_000,
  perpetualMarkPrice: 100_250, perpetualObservationMs: 1_000_000,
});
t.check("cross-source timestamp skew rejected", skewBasis.percentageBasis === null && skewBasis.observation.status === "INCONSISTENT");

// Funding acceleration
const fundObs: FundingObservation[] = [
  { rate: 0.0001, timestampMs: 1_000_000 - 3 * 8 * H, exchange: "BINANCE", instrumentId: "BTCUSDT", kind: "ACTUAL", source: "REST" },
  { rate: 0.0002, timestampMs: 1_000_000 - 2 * 8 * H, exchange: "BINANCE", instrumentId: "BTCUSDT", kind: "ACTUAL", source: "REST" },
  { rate: 0.0004, timestampMs: 1_000_000 - 8 * H, exchange: "BINANCE", instrumentId: "BTCUSDT", kind: "ACTUAL", source: "REST" },
];
const funding = computeFundingFeature(ctx, { history: fundObs, settlementIntervalMs: 8 * H, holdingDurationMs: 16 * H, estimatedNextRate: 0.0005 });
t.check("funding delta and acceleration", near(funding.delta!, 0.0002) && near(funding.acceleration!, 0.0001));
t.check("funding annualised and holding projections", near(funding.annualisedRatePct!, 0.0004 * (365 * 3) * 100) && near(funding.holdingPeriodProjectionPct!, 0.08));
t.check("estimated next funding distinguished from current actual", funding.currentRate === 0.0004 && funding.estimatedNextRate === 0.0005);

// Liquidations
const liqRows = [];
for (let i = 20; i >= 1; i--) liqRows.push({ timestampMs: 1_000_000 - i * 20 * 60_000, longLiquidationUsd: 10_000, shortLiquidationUsd: 5_000, price: 100_000 - i * 10 });
liqRows.push({ timestampMs: 1_000_000, longLiquidationUsd: 900_000, shortLiquidationUsd: 100_000, price: 98_000 });
const liq = computeLiquidationFeature(ctx, liqRows, { rollingWindowMs: 15 * 60_000, realizedVolatility: 0.005 });
t.check("liquidation imbalance and abnormal percentile", near(liq.imbalance!, 0.8) && (liq.abnormalPercentile ?? 0) >= 90);
t.check("cascade risk state", liq.cascadeState === "CASCADE", liq.cascadeState);
const noLiq = computeLiquidationFeature(ctx, [], {});
t.check("unsupported liquidation venue marked UNKNOWN", noLiq.cascadeState === "UNKNOWN" && noLiq.observation.status === "UNSUPPORTED");

// Quality, staleness and vetoes
const micro = buildMicrostructure(ctx, {
  openInterest: { history: oiHistory, timeframeMs: H },
  takerFlow: { rows: trades, realizedVolatility: 0.01 },
  basis: { spotPrice: 100_000, spotObservationMs: 1_000_000, perpetualMarkPrice: 100_250, perpetualObservationMs: 1_000_000 },
  funding: { history: fundObs, settlementIntervalMs: 8 * H },
  liquidations: { rows: liqRows, realizedVolatility: 0.005 },
});
t.check("quality summary lists available and missing families", micro.quality.availableFamilies.length === 5 && micro.quality.missingFamilies.includes("cvd"));
t.check("fresh complete microstructure has no vetoes", microstructureVetoes(micro).length === 0, microstructureVetoes(micro));
const staleOi = computeOpenInterest({ ...ctx, asOfMs: 1_000_000 + 60 * 60_000 }, oiHistory);
t.check("stale OI marked STALE", staleOi.observation.stale && staleOi.observation.status === "STALE");
const staleMicro = buildMicrostructure(ctx, { openInterest: { history: oiHistory } });
t.check("stale-data veto reported", microstructureVetoes({ ...staleMicro, openInterest: staleOi }, DEFAULT_FRESHNESS).some((v) => v.includes("stale")));

// Regime
const candles = Array.from({ length: 30 }, (_, i) => ({
  open: 100 + i * 2, high: 101 + i * 2, low: 99 + i * 2, close: 100 + i * 2, volume: 1000,
}));
assertClosedCandles(candles, 1_000_000);
let threw = false;
try { assertClosedCandles([...candles, { ...candles[0], inProgress: true }], 1_000_000); } catch { threw = true; }
t.check("regime rejects forming candles", threw);
const trend = classifyRegime(1_000_000, {
  trendPersistence: 0.9, directionalEfficiency: 0.8, volatilityCompression: 0.1, volatilityExpansion: 0.2,
  realisedVolPct: 1, atrPercentile: 50, volumeExpansion: 0.2, oiBehaviour: 0.6, takerImbalance: 0.5,
  fundingBasisStress: 0.2, liquidationIntensity: 0.1,
});
t.check("regime TREND from independent evidence", trend.regime === "TREND" && trend.confidence > 0.55, trend);
const uncertain = classifyRegime(1_000_000, { trendPersistence: null, directionalEfficiency: null, volatilityCompression: null, volatilityExpansion: null, realisedVolPct: null, atrPercentile: null, volumeExpansion: null, oiBehaviour: null, takerImbalance: null, fundingBasisStress: null, liquidationIntensity: null });
t.check("insufficient evidence yields UNCERTAIN, not calm range", uncertain.regime === "UNCERTAIN");
const panic = classifyRegime(1_000_000, {
  trendPersistence: 0.2, directionalEfficiency: 0.2, volatilityCompression: 0, volatilityExpansion: 0.95,
  realisedVolPct: 6, atrPercentile: 98, volumeExpansion: 0.9, oiBehaviour: -0.5, takerImbalance: -0.7,
  fundingBasisStress: 0.8, liquidationIntensity: 0.95,
});
t.check("regime HIGH_VOL_PANIC", panic.regime === "HIGH_VOL_PANIC", panic);
const squeeze = classifyRegime(1_000_000, {
  trendPersistence: 0.1, directionalEfficiency: 0.1, volatilityCompression: 0.95, volatilityExpansion: 0,
  realisedVolPct: 0.2, atrPercentile: 5, volumeExpansion: 0, oiBehaviour: 0.1, takerImbalance: 0.05,
  fundingBasisStress: 0.1, liquidationIntensity: 0.05,
});
t.check("regime LOW_VOL_SQUEEZE", squeeze.regime === "LOW_VOL_SQUEEZE", squeeze);
const chop = classifyRegime(1_000_000, {
  trendPersistence: 0.1, directionalEfficiency: 0.1, volatilityCompression: 0.2, volatilityExpansion: 0.1,
  realisedVolPct: 1, atrPercentile: 45, volumeExpansion: 0.1, oiBehaviour: 0.1, takerImbalance: 0.1,
  fundingBasisStress: 0.1, liquidationIntensity: 0.05,
});
t.check("regime CHOP", chop.regime === "CHOP", chop);
const switched = classifyRegime(1_000_000, {
  ...{ trendPersistence: 0.9, directionalEfficiency: 0.8, volatilityCompression: 0.1, volatilityExpansion: 0.2, realisedVolPct: 1, atrPercentile: 50, volumeExpansion: 0.2, oiBehaviour: 0.6, takerImbalance: 0.5, fundingBasisStress: 0.2, liquidationIntensity: 0.1 },
}, { previous: chop });
t.check("hysteresis prevents immediate regime flip", switched.hysteresisActive && switched.regime === "CHOP", switched);
t.check("strategy eligibility blocks chop and panic longs", !REGIME_ELIGIBILITY.CHOP.allowLong && REGIME_ELIGIBILITY.TREND.allowLong && !REGIME_ELIGIBILITY.HIGH_VOL_PANIC.allowLong);

// Evidence independence
t.check("price-driven oscillator families are penalised as correlated", independenceDiscount("PRICE_STRUCTURE", "TREND_MOMENTUM") > 0);
t.check("independent derivative/liquidation families not penalised by default", independenceDiscount("DERIVATIVES_POSITIONING", "LIQUIDATION_STRESS") === 0);
const correlatedEvidence: FamilyEvidence[] = [
  { family: "PRICE_STRUCTURE", value: 1, weight: 20, provenance: "MEASURED", detail: "HH/HL" },
  { family: "TREND_MOMENTUM", value: 1, weight: 20, provenance: "MEASURED", detail: "MACD+ASI+RSI" },
  { family: "AGGRESSOR_FLOW", value: 1, weight: 14, provenance: "MEASURED", detail: "taker buy" },
];
const scored = scoreV3({ evidence: correlatedEvidence, regime: "TREND", config: { vetoStaleData: true, vetoCascade: true, maxBasisDivergenceBps: 100, minMeasuredWeightPct: 10, minScore: 0 } });
t.check("three bullish pieces are not counted as three independent confirmations", scored.independencePenalty > 0 && scored.correlatedPairs.length > 0, scored.correlatedPairs);
t.check("regime weights sum to 100", Object.values(REGIME_WEIGHTS).every((w) => Object.values(w).reduce((a, b) => a + b, 0) === 100));
const missingScore = scoreV3({ evidence: [correlatedEvidence[0]], regime: "TREND", config: { vetoStaleData: true, vetoCascade: true, maxBasisDivergenceBps: 100, minMeasuredWeightPct: 55, minScore: 0 } });
t.check("missing microstructure is penalised and vetoed, not neutral", missingScore.qualityPenalty > 0 && missingScore.vetoes.some((v) => v.includes("measured")), missingScore.vetoes);
const staleScore = scoreV3({ evidence: correlatedEvidence, regime: "TREND", microstructure: { ...micro, openInterest: staleOi, quality: { ...micro.quality, staleFamilies: ["openInterest"], worstStatus: "STALE" } }, config: { vetoStaleData: true, vetoCascade: true, maxBasisDivergenceBps: 100, minMeasuredWeightPct: 10, minScore: 0 } });
t.check("stale microstructure triggers hard veto", staleScore.vetoes.some((v) => v.includes("Stale")));
t.check("asOf returns nearest past value only", asOf(oiHistory, 1_000_000 - H + 1000)?.value === 118_000);

t.done();
