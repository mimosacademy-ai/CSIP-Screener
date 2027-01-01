/**
 * V3.2 P0 reliability regression tests (deterministic, offline, no production DB).
 * Covers P0.1 drawdown units, P0.2 fail-closed portfolio risk, P0.3 independence
 * scoring and P0.4 unified approval in the production workflow.
 */
import { featureSeries } from "../src/lib/indicators/features";
import "./env.mts";
import { suite, near } from "./v3-helpers.mts";
import { makeLiveCostQuote } from "../src/lib/engine/liveCosting";
import { runPortfolioReplay } from "../src/lib/v3/replayEngine";
import { tradeStats, type ValidationTrade } from "../src/lib/v3/quantValidation";
import { decidePortfolioRisk, MemoryKillSwitchStore, type PortfolioRiskConfig } from "../src/lib/v3/portfolioRisk";
import { scoreV3, type FamilyEvidence, type FeatureFamily } from "../src/lib/v3/featureScore";
import { evaluateApproval, type ApprovalInput } from "../src/lib/v3/approval";
import {
  buildProductionApprovalInput,
  persistIfApproved,
  evaluateProductionApproval,
  isPublishableApproval,
  productionFamilyEvidence,
  type ProductionApprovalFacts,
} from "../src/lib/v3/productionApproval";
import { DEFAULT_SETTINGS, TF_MS } from "../src/lib/config";
import type { Candle } from "../src/lib/providers/types";
import type { MarketFlow } from "../src/lib/providers/flow";
import { syntheticBinanceEvidence } from "./v3-32-evidence-fixture.mts";
import type { CandidateEvaluation } from "../src/lib/engine/signal";
import type { LegState } from "../src/lib/engine/confluence";
import { projectSignalState, SIGNAL_STATES } from "../src/lib/engine/signalState";
import { canMove, LIFECYCLE, statesOf, TERMINAL, validityOf } from "../src/lib/engine/lifecycle";
import { evaluateEntryValidity, type StoredSignal } from "../src/lib/engine/validity";
import { newTrade, stepTrade } from "../src/lib/engine/trade";
import { decideMonitorSnapshot, indexMonitorSnapshots, SNAPSHOT_UNAVAILABLE_FROM } from "../src/lib/engine/monitorSnapshot";

const t = suite("V3.2 P0 reliability");
const AT = Date.UTC(2027, 0, 1, 1);

/* ------------------------------------------------------------------ *
 * P0.1 Drawdown: R units and percent of equity are different measures.
 * ------------------------------------------------------------------ */
{
  const ts = (r: number, idx: number, extra: Partial<ValidationTrade> = {}): ValidationTrade => ({
    id: `t${idx}`, signalMs: AT + idx * 60_000, exitMs: AT + idx * 60_000 + 30_000, r, ...extra,
  });
  // Chronological [+2R, -1R] gives 1R drawdown. With no equity basis it must NOT be labelled 1%.
  const noEquity = tradeStats([ts(-1, 2), ts(2, 1)]);
  t.check("P0.1 maxDrawdownR is chronological peak-to-trough in R", near(noEquity.maxDrawdownR, 1));
  t.check("P0.1 percent drawdown is null when no equity basis exists", noEquity.maxDrawdownPct === null && noEquity.drawdownMethod === "UNAVAILABLE", noEquity);

  // Net PnL equity curve from a supplied starting equity incl. costs.
  const netPnl = tradeStats([
    ts(2, 1, { netPnl: 200 }),
    ts(-1.5, 2, { netPnl: -150 }),
    ts(1, 3, { netPnl: 100 }),
  ], { initialEquity: 1000, bootstrapBlocks: 50 });
  // equity: 1000 -> 1200 -> 1050 -> 1150; peak 1200, trough 1050 => 150/1200 = 12.5%
  t.check("P0.1 net PnL equity drawdown is a true percentage of peak", near(netPnl.maxDrawdownPct ?? -1, 12.5) && netPnl.drawdownMethod === "NET_PNL", netPnl);
  t.check("P0.1 R drawdown is independent of the equity percentage", near(netPnl.maxDrawdownR, 1.5));

  // Variable risk sizing: each trade risks its own % of current equity, compounding.
  const sized = tradeStats([
    ts(2, 1, { riskPct: 1 }),
    ts(-1, 2, { riskPct: 2 }),
  ], { bootstrapBlocks: 50 });
  // 1 -> 1.02 -> 1.02*0.98 = 0.9996; (1.02-0.9996)/1.02 = 2%
  t.check("P0.1 variable sizing compounds per-trade risk into equity percent", sized.drawdownMethod === "RISK_SIZED_EQUITY" && near(sized.maxDrawdownPct ?? -1, 2), sized);

  // Missing / non-finite netPnl anywhere disqualifies the NET_PNL basis (no partial fabrication).
  const partial = tradeStats([
    ts(1, 1, { netPnl: 100 }),
    ts(-1, 2, { netPnl: Number.NaN }),
  ], { initialEquity: 1000, bootstrapBlocks: 50 });
  t.check("P0.1 incomplete PnL series never fabricates a percent drawdown", partial.maxDrawdownPct === null && partial.drawdownMethod === "UNAVAILABLE", partial);

  // M15 trades remain supported by generic statistics/validation.
  const m15 = tradeStats([ts(1, 1, { timeframe: "15m", netPnl: 50 }), ts(-0.5, 2, { timeframe: "15m", netPnl: -25 })], { initialEquity: 1000, bootstrapBlocks: 50 });
  t.check("P0.1 M15 trades still produce valid drawdown statistics", m15.trades === 2 && m15.maxDrawdownPct !== null);
}

/* ------------------------------------------------------------------ *
 * P0.2 Portfolio risk fails closed when mandatory stress inputs are missing.
 * ------------------------------------------------------------------ */
{
  const baseConfig: PortfolioRiskConfig = {
    equity: 10_000, maxConcurrent: 4, maxTotalRiskPct: 2, maxSameSide: 2, costPerTradePct: 0.2,
    dailyLoss: { dailyLossLimitPct: 2 }, maxStressLossPct: 5,
  };
  const pinLike = { exchange: "BINANCE", instrumentId: "BTCUSDT-PERP", marketType: "PERPETUAL", quoteCurrency: "USDT", source: "TEST" } as never;
  const candidate = { id: "c1", symbol: "BTCUSDT", direction: "LONG" as const, riskCash: 50, notional: 1600, kind: "RESERVATION" as const, pin: pinLike };
  const markInput = { dayStartEquity: 10_000, realisedPnlUtcDay: 0, positions: [] };
  const factors = { btc: Array.from({ length: 40 }, (_, i) => (i % 2 ? 0.004 : -0.003)), eth: Array.from({ length: 40 }, (_, i) => (i % 3 ? 0.003 : -0.002)) };
  const series = [{ symbol: "BTCUSDT", returns: Array.from({ length: 40 }, (_, i) => (i % 2 ? 0.005 : -0.004)), cluster: "BTC" as const }];
  const common = {
    candidate, reservations: [], markInput, killSwitchStore: new MemoryKillSwitchStore(), atMs: AT,
  };

  const missing = await decidePortfolioRisk({ ...common, config: baseConfig, positions: [] });
  t.check("P0.2 missing series/factors with stress budget => UNKNOWN (never allow)", missing.status === "UNKNOWN" && !missing.allowed && missing.missingInputs.length > 0, missing.missingInputs);
  t.check("P0.2 UNKNOWN risk records measured missing inputs", missing.vetoes.some((v) => !v.pass && v.rule === "Mandatory risk inputs"), missing.vetoes);

  const malformed = await decidePortfolioRisk({
    ...common, config: { ...baseConfig }, positions: [],
    factors: { btc: [0.1, 0.2], eth: [0.1] }, series,
  });
  t.check("P0.2 malformed/misaligned factors => UNKNOWN", malformed.status === "UNKNOWN" && !malformed.allowed, malformed.missingInputs);

  const shortHistory = await decidePortfolioRisk({
    ...common, config: baseConfig, positions: [],
    factors: { btc: factors.btc.slice(0, 10), eth: factors.eth.slice(0, 10) }, series: [{ ...series[0], returns: series[0].returns.slice(0, 10) }],
  });
  t.check("P0.2 insufficient history (<30 samples) => UNKNOWN", shortHistory.status === "UNKNOWN" && !shortHistory.allowed, shortHistory.missingInputs);

  const openPosition = {
    id: "p1", symbol: "ETHUSDT", direction: "LONG" as const, quantity: 1, entryPrice: 3000, markPrice: 3010, riskCash: 50,
  };
  const missingPositionSeries = await decidePortfolioRisk({
    ...common, config: { ...baseConfig, maxStressLossPct: undefined, stressScenarios: undefined },
    positions: [openPosition], factors, series,
  });
  t.check("P0.2 open position without its return series => UNKNOWN", missingPositionSeries.status === "UNKNOWN" && !missingPositionSeries.allowed, missingPositionSeries.missingInputs);

  const valid = await decidePortfolioRisk({
    ...common, config: { ...baseConfig, maxStressLossPct: 20 }, positions: [], factors, series,
  });
  t.check("P0.2 complete mandatory inputs allow the candidate", valid.status === "ALLOW" && valid.allowed && valid.missingInputs.length === 0, valid.vetoes.filter((v) => !v.pass));
}

/* ------------------------------------------------------------------ *
 * P0.3 Independence-adjusted score drives the headline decision.
 * ------------------------------------------------------------------ */
{
  const fam = (family: FeatureFamily, value: number | null): FamilyEvidence => ({
    family, value, weight: 10, provenance: value === null ? "MISSING" : "MEASURED", detail: "test",
  });
  const allHigh = scoreV3({
    regime: "TREND",
    evidence: ([
      "PRICE_STRUCTURE", "TREND_MOMENTUM", "DERIVATIVES_POSITIONING", "AGGRESSOR_FLOW",
      "LIQUIDITY_ORDERBOOK", "FUNDING_BASIS", "LIQUIDATION_STRESS", "VOLATILITY_REGIME",
    ] as FeatureFamily[]).map((f) => fam(f, 0.9)),
  });
  t.check("P0.3 headline score is explicitly independence-adjusted", allHigh.scoreAdjustedBasis === true);
  t.check("P0.3 raw counterfactual score is retained for explainability only", allHigh.rawScore > allHigh.score && allHigh.rawSignedEvidence > allHigh.adjustedSignedEvidence, { score: allHigh.score, rawScore: allHigh.rawScore });
  t.check("P0.3 correlated price families carry a positive independence penalty", allHigh.independencePenalty > 0 && allHigh.correlatedPairs.length >= 3, allHigh.correlatedPairs);
  const trend = allHigh.families.find((f) => f.family === "TREND_MOMENTUM")!;
  t.check("P0.3 correlated family effective weight is reduced", trend.effectiveWeight < trend.weight && trend.effectiveWeight > 0, trend);
  const independent = scoreV3({ regime: "TREND", evidence: [fam("PRICE_STRUCTURE", 0.9), fam("AGGRESSOR_FLOW", 0.9)] });
  t.check("P0.3 a non-price family is not discounted against price evidence", independent.independencePenalty === 0 && independent.score === independent.rawScore, independent.independencePenalty);
  t.check("P0.3 direction follows adjusted signed evidence", allHigh.direction === "LONG");
}

/* ------------------------------------------------------------------ *
 * P0.4 Production approval adapter + shared engine.
 * ------------------------------------------------------------------ */
function makeCandles(count: number): Candle[] {
  const out: Candle[] = [];
  let price = 100;
  for (let i = 0; i < count; i++) {
    const openTimeMs = AT - (count - i) * TF_MS["1h"];
    // Strong but realistic uptrend: 4 up bars then a small pullback.
    const change = i % 5 === 4 ? -0.001 : 0.003;
    const open = price;
    price = price * Math.exp(change);
    const high = Math.max(open, price) * 1.0008;
    const low = Math.min(open, price) * 0.9992;
    out.push({
      openTimeMs, closeTimeMs: openTimeMs + TF_MS["1h"], open, high, low, close: price,
      volume: i === count - 1 ? 1500 : 1000, turnover: 100_000 * i, inProgress: false,
    });
  }
  return out;
}

async function makeFacts(): Promise<ProductionApprovalFacts> {
  const closedCandles = makeCandles(80);
  const close = closedCandles.at(-1)!.close;
  const entry = Number(close.toFixed(2));
  const stop = Number((entry * 0.97).toFixed(2));
  const tp = [1.05, 1.10, 1.16].map((m) => Number((entry * m).toFixed(2)));
  const rec: CandidateEvaluation = {
    tf: "1h", direction: "LONG", setup: true, score: 86, rating: "A", breakdown: [], reasons: [], conflicts: [], gates: [],
    triggerType: "BREAKOUT", triggerPrice: entry, entryZoneLow: entry * 0.998, entryZoneHigh: entry * 1.002, entryPrice: entry,
    stopLoss: stop, invalidationLevel: stop * 0.99, slSource: "SWING", tp1: tp[0], tp2: tp[1], tp3: tp[2],
    rrTp1: 1, rrTp2: 2.33, rrTp3: 4, netRr: 2.4, anchorMs: AT - TF_MS["1h"], atr: entry * 0.01, atrPct: 1,
    notes: [], missing: [], stopAtr: 1,
  };
  const leg: LegState = {
    direction: "LONG", bars: 80, close: entry, openTimeMs: AT - TF_MS["1h"], closeTimeMs: AT, atr: entry * 0.01, atrPct: 1,
    smc: { age: 1, trendAgrees: true, choch: true, fvg: false, anchorMs: AT - 2 * TF_MS["1h"], invalidation: stop },
    vmc: { trigger: "DOT", age: 1, momentum: true, opposingDivergence: false, goldDot: true, moneyFlow: true, wt1: 55, wt2: 60 },
    ema: { value: entry * 0.99, side: 1 },
    macd: { value: 0.4, signal: 0.2, agrees: true, expanding: true },
    asi: { value: 1, average: 0.5, agrees: true, rising: true },
    features: {
      ema20: entry * 0.998, ema50: entry * 0.995, ema200: entry * 0.99, emaStack: 1, slopeAtr: 2, rsi: 70,
      bbPos: 0.8, bbWidthPct: 2, relVolume: 1.3, volumeBalance: 1, atrRank: 0.5, swing: "HH_HL", rangePos: 0.2, stretchAtr: 0.5,
    },
    turned: false,
  };
  const flow: MarketFlow = {
    exchange: "BINANCE", instrument: "USDT_PERPETUAL", symbol: "BTCUSDT",
    bid: entry - 0.05, ask: entry + 0.05, openInterestUsd: 5_000_000_000,
    exchangeTimeMs: AT - 1000, fundingObservationMs: AT - 2000, receivedAtMs: AT - 500,
    spreadPct: 0.1, imbalance: 1, depthUsd: 2_000_000, fundingRate: -0.0005, turnover24h: 1_000_000_000,
  };
  const returns = Array.from({ length: 40 }, (_, i) => (i % 3 === 0 ? -0.004 : 0.006));
  const factors = {
    btc: Array.from({ length: 40 }, (_, i) => (i % 2 ? 0.004 : -0.002)),
    eth: Array.from({ length: 40 }, (_, i) => (i % 4 === 0 ? -0.003 : 0.003)),
  };
  return {
    atMs: AT, timeframe: "1h", mode: "RESEARCH", exchange: "BINANCE", symbol: "BTCUSDT", instrumentId: "BTCUSDT-PERP",
    rec, leg, closedCandles, flow,
    venueEvidence: (await syntheticBinanceEvidence(AT)).evidence,
    settings: { ...DEFAULT_SETTINGS },
    account: { equity: 10_000, dayStartEquity: 10_000, dayPnl: 0, open: [] },
    positions: [], reservations: [],
    series: [{ symbol: "BTCUSDT", returns, cluster: "BTC" }],
    factors,
    killSwitchStore: new MemoryKillSwitchStore(),
  };
}

{
  const facts = await makeFacts();
  const evidence = productionFamilyEvidence(facts);
  t.check("P0.4 adapter maps all eight families deterministically", evidence.length === 8 && evidence.every((e) => e.provenance === "MEASURED"), evidence.map((e) => [e.family, e.provenance, e.value]));
  const outcome = await evaluateProductionApproval(facts);
  t.check("P0.4 synthetic provider fixture exercises shared approval in research", outcome.status === "APPROVED" && outcome.approved && isPublishableApproval(outcome), outcome.vetoes);
  const production = await evaluateProductionApproval({ ...facts, mode: "PRODUCTION" });
  t.check("P0.4 synthetic provider fixture cannot approve in production", !production.approved && !isPublishableApproval(production)
    && production.result.score.families.find((f) => f.family === "LIQUIDATION_STRESS")?.provenance === "ESTIMATED", production.vetoes);
  // The indicator reports the ATR rank as a fraction; the V3 regime and score rules are written in percent.
  const atRank = async (atrRank: number) => {
    const ranked = { ...facts, leg: { ...facts.leg, features: { ...facts.leg.features, atrRank } } };
    return { volatility: productionFamilyEvidence(ranked).find((e) => e.family === "VOLATILITY_REGIME")!.value, percent: buildProductionApprovalInput(ranked).regimeEvidence.atrPercentile };
  };
  const [middle, panic, quiet] = [await atRank(0.5), await atRank(0.97), await atRank(0.05)];
  t.check("P0.4 an ordinary ATR rank counts as normal volatility, and both extremes do not",
    middle.volatility === 0.25 && panic.volatility === -0.15 && quiet.volatility === -0.15 && middle.percent === 50 && panic.percent === 97, { middle, panic, quiet });
  const real = featureSeries(facts.closedCandles.concat(makeCandles(150)), { lastSwingHigh: [], lastSwingLow: [] }).atrRank.filter(Number.isFinite);
  t.check("P0.4 the indicator's own ATR rank is a fraction from 0 to 1", real.length > 0 && real.every((v) => v >= 0 && v <= 1), real.slice(-3));
  // Replay/production equivalence: the mutated production input evaluated directly gives the same verdict.
  const direct = await evaluateApproval(buildProductionApprovalInput(facts));
  t.check("P0.4 production path and direct shared-engine path agree exactly", direct.status === outcome.status && near(direct.score.score, outcome.result.score.score) && direct.vetoes.length === outcome.vetoes.length);

  // Rejected candidate: conservative score threshold rejects and cannot be published.
  const rejected = await evaluateProductionApproval({ ...facts, scoreConfig: { ...(outcome.input.scoreConfig ?? { vetoStaleData: true, vetoCascade: true, maxBasisDivergenceBps: 100, minMeasuredWeightPct: 55, minScore: 70 }), minScore: 99 } });
  t.check("P0.4 rejected candidate is not publishable", rejected.status === "REJECTED" && !rejected.approved && !isPublishableApproval(rejected) && rejected.vetoes.some((v) => v.gate === "SCORE"), rejected.vetoes);
  const input = buildProductionApprovalInput(facts);
  const directRejected = await evaluateApproval({ ...input, scoreConfig: { ...(input.scoreConfig ?? { vetoStaleData: true, vetoCascade: true, maxBasisDivergenceBps: 100, minMeasuredWeightPct: 55, minScore: 70 }), minScore: 99 } });
  t.check("P0.4 direct shared engine rejects the same candidate identically", directRejected.status === "REJECTED" && !directRejected.approved);
  const opposed = await evaluateApproval({ ...input, familyEvidence: evidence.map((e) => ({ ...e, value: -1 })) });
  t.check("P0.3 opposite adjusted evidence vetoes publication regardless of score magnitude",
    opposed.score.direction === "SHORT" && !opposed.approved && opposed.vetoes.some((v) =>
      v.gate === "SCORE" && v.reason === "Adjusted evidence supports SHORT, not LONG"), opposed.vetoes);

  // UNKNOWN candidate: missing mandatory portfolio risk inputs can never publish.
  const unknown = await evaluateProductionApproval({
    ...facts,
    positions: [{ id: "open-eth", symbol: "ETHUSDT", direction: "LONG", quantity: 1, entryPrice: 3000, markPrice: 3010, riskCash: 50 }],
    factors: { btc: [], eth: [] },
  });
  t.check("P0.4 missing mandatory risk inputs => UNKNOWN, never publishable", unknown.status === "UNKNOWN" && !unknown.approved && !isPublishableApproval(unknown) && unknown.vetoes.some((v) => v.gate === "RISK_DATA"), unknown.vetoes);

  // Missing venue data is reported as missing evidence, not fabricated.
  const noFlow = await evaluateProductionApproval({ ...facts, flow: null, venueEvidence: null });
  const noFlowEvidence = productionFamilyEvidence({ ...facts, flow: null, venueEvidence: null });
  t.check("P0.4 absent venue/history data is marked MISSING, never fabricated", noFlowEvidence.filter((e) => e.provenance === "MISSING").length >= 4 && !isPublishableApproval(noFlow), noFlowEvidence.map((e) => [e.family, e.provenance]));
  t.check("P0.4 rejected/UNKNOWN outcomes serialize no actionable approval status", unknown.vetoes.length > 0 && noFlow.vetoes.length > 0);

  // Section 5 decision context is produced for an approved outcome (for persistence in indicators JSONB).
  const { buildDecisionContext } = await import("../src/lib/v3/productionApproval");
  const ctx = buildDecisionContext({
    atMs: AT, exchange: "BINANCE", symbol: "BTCUSDT", direction: "LONG", strategyVersion: "v3.2",
    referencePrice: facts.flow!.bid! + 0.05, rec: facts.rec, flow: facts.flow, closedCandles: facts.closedCandles,
    mtfRows: [{ tf: "4h", direction: "LONG", score: 80 }], status: "WAITING", expiresAtMs: AT + 6 * TF_MS["1h"],
    invalidationLevel: facts.rec.stopLoss, outcome,
  });
  const required = [
    "pair", "exchange", "direction", "strategyVersion", "generationTimestamp", "currentStatus", "referencePrice",
    "entryTriggerType", "entryTriggerPrice", "entryZone", "executablePriceAssessment", "stopLoss", "takeProfit",
    "netRiskReward", "qualityScore", "marketRegime", "higherTimeframeConfirmation", "dataFreshness",
    "executionCostEstimate", "portfolioRiskApproval", "invalidationRules", "expiration",
  ];
  t.check("P0.4 section 5 decision context contains every required field", required.every((k) => k in ctx && ctx[k] !== undefined), required.filter((k) => !(k in ctx)));
}

/* ------------------------------------------------------------------ *
 * P0.5 Signal lifecycle: six required states, freshness and fill rules.
 * ------------------------------------------------------------------ */
{
  t.check("P0.5 canonical states are exactly the six required", SIGNAL_STATES.join() === "WAITING,ACTIVE,MISSED,INVALIDATED,EXPIRED,IN_POSITION", SIGNAL_STATES);
  const active = projectSignalState({ dataFresh: true, inEntryZone: true, nowMs: AT });
  t.check("P0.5 ACTIVE requires fresh data and valid entry conditions", active.state === "ACTIVE" && active.actionable === true && active.executionStatus === "NONE", active);
  const stale = projectSignalState({ dataFresh: false, inEntryZone: true, nowMs: AT });
  t.check("P0.5 stale data can never stay actionable", stale.state === "WAITING" && stale.actionable === false, stale);
  const noData = projectSignalState({ dataFresh: true, inEntryZone: true, nowMs: AT, criticalDataComplete: false });
  t.check("P0.5 missing critical data prevents actionable status", noData.state === "WAITING" && noData.actionable === false, noData);
  const waiting = projectSignalState({ dataFresh: true, inEntryZone: false, nowMs: AT });
  t.check("P0.5 WAITING is fresh but outside the entry zone and not actionable", waiting.state === "WAITING" && waiting.actionable === false, waiting);

  // IN_POSITION requires a recorded simulated fill; a mere label is not enough.
  const labelOnly = projectSignalState({ candidateState: "IN_POSITION", dataFresh: true, inEntryZone: true, nowMs: AT });
  t.check("P0.5 candidate label IN_POSITION without a fill is not IN_POSITION", labelOnly.state === "ACTIVE" && labelOnly.executionStatus === "NONE", labelOnly);
  const filled = projectSignalState({ dataFresh: true, inEntryZone: true, nowMs: AT, triggeredAt: new Date(AT - 1000), entryPrice: 100.5 });
  t.check("P0.5 recorded simulated fill gives IN_POSITION and is not actionable as an entry", filled.state === "IN_POSITION" && filled.executionStatus === "IN_POSITION" && filled.actionable === false, filled);
  const paperFilled = projectSignalState({ dataFresh: false, inEntryZone: false, nowMs: AT, simulatedFillRecorded: true });
  t.check("P0.5 recorded paper fill stays IN_POSITION without live data", paperFilled.state === "IN_POSITION", paperFilled);

  const missed = projectSignalState({ entryStatus: "MISSED_ENTRY", dataFresh: true, inEntryZone: true, nowMs: AT });
  t.check("P0.5 MISSED is terminal and never actionable", missed.state === "MISSED" && missed.terminal && !missed.actionable, missed);
  const invalid = projectSignalState({ entryStatus: "INVALIDATED", dataFresh: true, inEntryZone: true, nowMs: AT });
  t.check("P0.5 INVALIDATED is terminal and never actionable", invalid.state === "INVALIDATED" && invalid.terminal && !invalid.actionable, invalid);
  const expired = projectSignalState({ entryStatus: "WAITING_FOR_ENTRY", expiresAt: new Date(AT - 1), dataFresh: true, inEntryZone: true, nowMs: AT });
  t.check("P0.5 past expiry is EXPIRED even with fresh price in the zone", expired.state === "EXPIRED" && expired.terminal && !expired.actionable, expired);
  t.check("P0.5 expired/missed/invalidated/closed cannot reactivate", !canMove("EXPIRED", "ACTIVE") && !canMove("EXPIRED", "WAITING_ENTRY") && !canMove("MISSED", "ACTIVE") && !canMove("INVALIDATED", "WAITING_ENTRY") && !canMove("CLOSED", "IN_POSITION"));
  t.check("P0.5 state graph includes IN_POSITION only after fill and cannot return to entry states", canMove("ACTIVE", "IN_POSITION") && !canMove("IN_POSITION", "ACTIVE") && !canMove("IN_POSITION", "WAITING_ENTRY"));
  t.check("P0.5 terminal states include MISSED and IN_POSITION is not terminal", TERMINAL.includes("MISSED") && TERMINAL.includes("EXPIRED") && TERMINAL.includes("INVALIDATED") && !TERMINAL.includes("IN_POSITION"));
  t.check("P0.5 lifecycle state list retains legacy states alongside the required ones", ["WAITING_ENTRY", "ACTIVE", "IN_POSITION", "MISSED", "EXPIRED", "INVALIDATED"].every((s) => (LIFECYCLE as readonly string[]).includes(s)));

  // statesOf transitions derived from the shared trade plan.
  const plan = { direction: "LONG" as const, entry: 100, zoneLow: 99.5, zoneHigh: 100.5, stop: 98, tp: [102, 104, 106] as [number, number, number], confirmedMs: AT - TF_MS["1h"], entryExpiresMs: AT + 3 * TF_MS["1h"], maxHoldMs: 100 * TF_MS["1h"] };
  const bar = (i: number, open: number, high: number, low: number, close: number) => ({ openMs: AT + i * TF_MS["1h"], closeMs: AT + (i + 1) * TF_MS["1h"] - 1, open, high, low, close });
  const fillStep = stepTrade(plan, newTrade(), bar(0, 100.2, 100.8, 99.9, 100.4), 0.1);
  t.check("P0.5 a fill records ACTIVE then IN_POSITION", fillStep.fill !== null && statesOf(newTrade(), fillStep).join() === "ACTIVE,IN_POSITION", statesOf(newTrade(), fillStep));
  const held = stepTrade(plan, fillStep, bar(1, 100.4, 100.9, 100.1, 100.8), 0.1);
  t.check("P0.5 open position stays IN_POSITION between readings", statesOf(fillStep, held).join() === "" && fillStep.phase === "OPEN");
  const closeStep = stepTrade(plan, fillStep, bar(1, 100.4, 100.9, 97.5, 97.8), 0.1);
  t.check("P0.5 stop hit closes an IN_POSITION trade with CLOSED", closeStep.status === "STOP_LOSS_HIT" && statesOf(fillStep, closeStep).join() === "CLOSED");
  const missStep = stepTrade(plan, newTrade(), bar(0, 101, 102.6, 100.8, 102.2), 0.1);
  t.check("P0.5 TP1 reached before entry records MISSED", missStep.status === "MISSED_ENTRY" && statesOf(newTrade(), missStep).join() === "MISSED", missStep.status);

  // Stored signal row evaluated at a live price: the pure row projection.
  const base: StoredSignal = {
    direction: "LONG", entryTf: "1h", triggerPrice: 100, entryZoneLow: 99.5, entryZoneHigh: 100.5,
    entryPrice: null, stopLoss: 98, tp1: 102, tp2: 104, tp3: 106, entryStatus: "WAITING_FOR_ENTRY",
    confirmedAt: new Date(AT - TF_MS["1h"]), detectedAt: new Date(AT - TF_MS["1h"]), triggeredAt: null,
    expiresAt: new Date(AT + 3 * TF_MS["1h"]), exitAt: null, exitPrice: null, realizedR: null, maxFavorableR: null, maxAdverseR: null,
  };
  const liveValid = evaluateEntryValidity(base, 100.1, DEFAULT_SETTINGS, AT);
  t.check("P0.5 evaluateEntryValidity exposes ACTIVE/actionable only for fresh valid entry", liveValid.lifecycleState === "ACTIVE" && liveValid.actionable === true, liveValid);
  const liveStale = evaluateEntryValidity(base, null, DEFAULT_SETTINGS, AT);
  t.check("P0.5 no live price => WAITING, not actionable", liveStale.lifecycleState === "WAITING" && liveStale.actionable === false && validityOf(liveStale.entryStatus, { fresh: false, inZone: liveStale.insideEntryZone }) === "NO LIVE DATA", liveStale);
  const liveMissing = evaluateEntryValidity(base, 100.1, DEFAULT_SETTINGS, AT, { criticalDataComplete: false });
  t.check("P0.5 missing critical data => WAITING, not actionable, NO LIVE DATA label", liveMissing.lifecycleState === "WAITING" && liveMissing.actionable === false && validityOf(liveMissing.entryStatus, { fresh: true, inZone: true }, false) === "NO LIVE DATA", liveMissing);
  const liveFilled = evaluateEntryValidity({ ...base, entryStatus: "ACTIVE", triggeredAt: new Date(AT - 60_000), entryPrice: 100.05 }, 101, DEFAULT_SETTINGS, AT);
  t.check("P0.5 recorded fill projects IN_POSITION", liveFilled.lifecycleState === "IN_POSITION" && liveFilled.actionable === false, liveFilled);
  const liveExpired = evaluateEntryValidity({ ...base, expiresAt: new Date(AT - 1000) }, 100.1, DEFAULT_SETTINGS, AT);
  t.check("P0.5 expired signal at a fresh price stays EXPIRED and cannot activate", liveExpired.lifecycleState === "EXPIRED" && liveExpired.actionable === false, liveExpired);
}

/* ------------------------------------------------------------------ *
 * P0.7 Monitor cost-basis snapshot lookup: no repeated per-signal errors.
 * ------------------------------------------------------------------ */
{
  const quote = makeLiveCostQuote(DEFAULT_SETTINGS, { exchange: "BINANCE" });
  const snapshot = { id: "original", takenAtMs: AT, symbol: "BTCUSDT", exchange: "BINANCE", instrument: "USDT_PERPETUAL", tf: "1h", direction: "LONG",
    basis: { costs: { feeRatePct: 0.04, slippagePct: 0.1, fundingReservePct: 0.03, quote } } };
  const expected = { signalId: "ok", snapshotId: "original", symbol: "BTCUSDT", exchange: "BINANCE", timeframe: "1h", direction: "LONG" };
  const map = indexMonitorSnapshots([
    { signalId: "ok", ownerSignalId: "ok", state: "WAITING_ENTRY", data: snapshot },
    { signalId: "missing", state: "WAITING_ENTRY", data: null },
    { signalId: "flagged", state: "DATA_UNAVAILABLE", data: { basis: { costs: {} } } },
    { signalId: "active-missing", state: "ACTIVE", data: null },
    { signalId: "position-missing", state: "IN_POSITION", data: null },
  ]);
  const decide = (key: string, transient: string | null = null) => decideMonitorSnapshot(map.get(key), transient, { expected });
  const ok = decide("ok");
  t.check("P0.7 monitor uses only the immutably saved cost quote", ok.action === "PROCESS" && ok.quote.totalPct === quote.totalPct && ok.quote !== quote, ok);
  const missing = decide("missing");
  t.check("P0.7 missing snapshot row is marked unavailable, never fabricated", missing.action === "MARK_UNAVAILABLE" && missing.candidateState === "WAITING_ENTRY" && SNAPSHOT_UNAVAILABLE_FROM.includes("WAITING_ENTRY"), missing);
  t.check("P0.7 an already flagged invalid snapshot is skipped quietly", decide("flagged").action === "SKIP_UNAVAILABLE");
  t.check("P0.7 active and in-position signals with missing basis are marked unavailable", decide("active-missing").action === "MARK_UNAVAILABLE" && decide("position-missing").action === "MARK_UNAVAILABLE");
  t.check("P0.7 a missing candidate row never processes", decide("dangling").action === "MARK_UNAVAILABLE");
  t.check("P0.7 transient query failures do not classify even valid snapshots", decide("ok", "timeout").action === "SKIP_TRANSIENT");
  const classify = (data: unknown, ownerSignalId = "ok") => decideMonitorSnapshot({ state: "IN_POSITION", ownerSignalId, data }, null, { expected });
  t.check("wrong owner or changed identity never reuses another signal's quote",
    classify(snapshot, "other").action === "MARK_UNAVAILABLE" && classify({ ...snapshot, direction: "SHORT" }).action === "MARK_UNAVAILABLE");
  t.check("invalid optional funding metadata and malformed cost config are refused",
    classify({ ...snapshot, basis: { costs: { ...snapshot.basis.costs, quote: { ...quote, estimatedFundingWindows: -1 } } } }).action === "MARK_UNAVAILABLE"
    && classify({ ...snapshot, basis: { costs: { ...snapshot.basis.costs, execution: [] } } }).action === "MARK_UNAVAILABLE");
  t.check("missing saved quote is unavailable instead of being repriced with current settings",
    classify({ ...snapshot, basis: { costs: { ...snapshot.basis.costs, quote: undefined } } }).action === "MARK_UNAVAILABLE");
}

{
  const { createV3TestDb } = await import("../src/lib/v3/testDb");
  const { PostgresKillSwitchStore } = await import("../src/lib/v3/postgresKillSwitchStore");
  const { exec, close } = await createV3TestDb();
  try {
    await exec.query("CREATE UNIQUE INDEX test_signal_key ON signals(signal_id)");
    const facts = await makeFacts();
    const freshStore = () => new PostgresKillSwitchStore(exec);
    const approved = await evaluateProductionApproval({ ...facts, killSwitchStore: freshStore() });
    const rejected = await evaluateProductionApproval({ ...facts, flow: null, killSwitchStore: freshStore() });
    const unknown = await evaluateProductionApproval({ ...facts, killSwitchStore: new PostgresKillSwitchStore({ query: async () => { throw new Error("unavailable"); } }) });
    const publish = async (result: typeof approved, id: string) => persistIfApproved(result, () => exec.query(
      `INSERT INTO signals (signal_id, symbol, exchange, direction, entry_tf, candle_open_time_ms,
        trigger_price, entry_zone_low, entry_zone_high, stop_loss, invalidation_level, tp1, tp2, tp3,
        rr_tp1, rr_tp2, rr_tp3, risk_per_unit) VALUES ($1, 'BTCUSDT', 'BINANCE', 'LONG', '1h', $2,
          100, 99, 101, 97, 97, 103, 106, 109, 1, 2, 3, 3) ON CONFLICT (signal_id) DO NOTHING`, [id, AT]));
    await publish(rejected, "rejected");
    await publish(unknown, "unknown");
    await publish(approved, "approved");
    await publish(approved, "approved");
    const { rows } = await exec.query<{ signal_id: string }>("SELECT signal_id FROM signals");
    t.check("approved-only persistence inserts one row and is idempotent against the signal key", rows.length === 1 && rows[0].signal_id === "approved", rows);
    t.check("missing order book is a venue veto and a failed DB latch read is UNKNOWN", rejected.status === "REJECTED" && rejected.vetoes.some((v) => v.reason === "STALE_ORDER_BOOK") && unknown.status === "UNKNOWN");
    await freshStore().activate({ reason: "regression fixture", activatedAtMs: AT, triggeringEquity: null });
    const latched = await evaluateProductionApproval({ ...facts, killSwitchStore: freshStore() });
    t.check("a fresh approval worker sees the durable active latch", !latched.approved && latched.result.killSwitchActive);
  } finally { await close(); }
}

// Serialize the observation envelope once; independently adapt it in the
// scanner approval adapter and inside the portfolio replay engine. This is not
// a publication or market-performance test: source messages are synthetic.
{
  const fixture = await makeFacts();
  const flow = fixture.flow!, leg = fixture.leg, evidence = fixture.venueEvidence!;
  const HOUR = TF_MS["1h"];
  // One long sequence rather than a few happy cases: each input is weakened,
  // removed, aged or dated in the future on its own.
  const cases: Array<{ id: string; patch: Partial<ProductionApprovalFacts>; status: "APPROVED" | "REJECTED" | "UNKNOWN"; latched?: boolean }> = [
    { id: "complete", patch: {}, status: "APPROVED" },
    { id: "complete-labelled-recorded", patch: { venueEvidence: { ...evidence, origin: "RECORDED_PROVIDER" } }, status: "APPROVED" },
    { id: "missing-factors", patch: { factors: { btc: [], eth: [] } }, status: "UNKNOWN" },
    { id: "missing-returns", patch: { series: [] }, status: "UNKNOWN" },
    { id: "future-history", patch: { riskHistoryAsOfMs: AT + 1 }, status: "UNKNOWN" },
    { id: "missing-book-and-funding", patch: { flow: null }, status: "REJECTED" },
    { id: "missing-venue-evidence", patch: { venueEvidence: null }, status: "REJECTED" },
    { id: "stale-book", patch: { flow: { ...flow, exchangeTimeMs: AT - HOUR, fundingObservationMs: AT - HOUR, receivedAtMs: AT - HOUR } }, status: "REJECTED" },
    { id: "future-book", patch: { flow: { ...flow, exchangeTimeMs: AT + HOUR, fundingObservationMs: AT + HOUR, receivedAtMs: AT + HOUR } }, status: "REJECTED" },
    { id: "weak-structure", patch: { leg: { ...leg, smc: { ...leg.smc, trendAgrees: false, choch: false }, features: { ...leg.features, swing: "MIXED", emaStack: 0 } } }, status: "REJECTED" },
    { id: "opposing-structure", patch: { leg: { ...leg, ema: { ...leg.ema, side: -1 }, macd: { ...leg.macd, agrees: false }, features: { ...leg.features, swing: "LH_LL", emaStack: -1, slopeAtr: -2, rsi: 30 } } }, status: "REJECTED" },
    { id: "short-against-long-evidence", patch: { rec: { ...fixture.rec, direction: "SHORT", stopLoss: fixture.rec.entryPrice * 1.03, invalidationLevel: fixture.rec.entryPrice * 1.04,
      tp1: fixture.rec.entryPrice * 0.95, tp2: fixture.rec.entryPrice * 0.9, tp3: fixture.rec.entryPrice * 0.84 } }, status: "REJECTED" },
    { id: "kill-switch", patch: {}, status: "REJECTED", latched: true },
  ];
  for (const { id, patch, status, latched } of cases) {
    const { killSwitchStore: _fixtureStore, ...serialized } = fixture;
    const envelope = JSON.stringify({ ...serialized, ...patch });
    const store = new MemoryKillSwitchStore();
    if (latched) await store.save({ active: true, dayUtc: Math.floor(AT / 86_400_000) * 86_400_000, reason: "parity fixture", activatedAtMs: AT, triggeringEquity: null, resetAtMs: null, resetAuthorisedBy: null });
    const read = (): ProductionApprovalFacts => ({ ...JSON.parse(envelope), killSwitchStore: store });
    const production = await evaluateProductionApproval(read());
    const observations = read();
    const { rec } = observations;
    const plan = {
      direction: rec.direction, entry: rec.entryPrice, zoneLow: rec.entryZoneLow!, zoneHigh: rec.entryZoneHigh!,
      stop: rec.stopLoss!, tp: [rec.tp1, rec.tp2, rec.tp3] as [number, number, number],
      confirmedMs: AT, entryExpiresMs: AT + TF_MS["1h"], maxHoldMs: 4 * TF_MS["1h"],
    };
    const replay = await runPortfolioReplay({
      candidates: [{ id, atMs: AT, timeframe: observations.timeframe, pin: production.input.pin, plan, observations,
        quantity: production.input.blended.quantity, forwardBars: [], regime: production.result.regime.regime,
        costPct: production.input.risk.config.costPerTradePct }],
      datasetId: "v3.2-synthetic-observation-parity", initialEquity: observations.account.equity, mode: "RESEARCH",
      minBlendedNetRR: production.input.minBlendedNetRR, endMs: AT, nowMs: AT, killSwitchStore: store,
    });
    const decision = replay.decisions[0];
    const reasons = (list: ReadonlyArray<{ gate: string; reason: string }>) => JSON.stringify(list.map((v) => `${v.gate}: ${v.reason}`).sort());
    t.check(`adapter and portfolio replay agree on ${id}`,
      production.status === status && decision?.status === status &&
      decision.score === production.result.score.score && reasons(production.vetoes) === reasons(replay.vetoes) &&
      JSON.stringify(production.result.missingInputs) === JSON.stringify(decision.missingInputs) &&
      replay.ledger.length === (status === "APPROVED" ? 1 : 0), { decision, scanner: production.vetoes, replay: replay.vetoes });
    if (process.env.CSIP_STAGING_DIAGNOSTICS === "1") console.log(`STAGING_DIAGNOSTICS ${JSON.stringify({
      scope: "synthetic observation adapter and portfolio replay; not scanner publication", id, scanner: production.status, replay: decision,
    })}`);
  }
}

t.done();
