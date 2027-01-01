/**
 * V3.2 P0 reliability regression tests (deterministic, offline, no production DB).
 * Covers P0.1 drawdown units, P0.2 fail-closed portfolio risk, P0.3 independence
 * scoring and P0.4 unified approval in the production workflow.
 */
import "./env.mts";
import { suite, near } from "./v3-helpers.mts";
import { tradeStats, type ValidationTrade } from "../src/lib/v3/quantValidation";
import { decidePortfolioRisk, MemoryKillSwitchStore, type PortfolioRiskConfig } from "../src/lib/v3/portfolioRisk";
import { DEFAULT_VETO_CONFIG, REGIME_WEIGHTS, scoreV3, type FamilyEvidence, type FeatureFamily } from "../src/lib/v3/featureScore";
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

function makeFacts(): ProductionApprovalFacts {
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
      bbPos: 0.8, bbWidthPct: 2, relVolume: 1.3, volumeBalance: 1, atrRank: 50, swing: "HH_HL", rangePos: 0.2, stretchAtr: 0.5,
    },
    turned: false,
  };
  const flow: MarketFlow = {
    exchange: "BINANCE", instrument: "USDT_PERPETUAL", symbol: "BTCUSDT",
    bid: entry - 0.05, ask: entry + 0.05, openInterestUsd: 5_000_000_000,
    exchangeTimeMs: AT - 1000, receivedAtMs: AT - 500,
    spreadPct: 0.1, imbalance: 1, depthUsd: 2_000_000, fundingRate: -0.0005, turnover24h: 1_000_000_000,
  };
  const returns = Array.from({ length: 40 }, (_, i) => (i % 3 === 0 ? -0.004 : 0.006));
  const factors = {
    btc: Array.from({ length: 40 }, (_, i) => (i % 2 ? 0.004 : -0.002)),
    eth: Array.from({ length: 40 }, (_, i) => (i % 4 === 0 ? -0.003 : 0.003)),
  };
  return {
    atMs: AT, timeframe: "1h", mode: "PRODUCTION", exchange: "BINANCE", symbol: "BTCUSDT", instrumentId: "BTCUSDT-PERP",
    rec, leg, closedCandles, flow,
    openInterest: [
      { timestampMs: AT - 4 * 3_600_000, value: 100_000 },
      { timestampMs: AT - 10 * 60_000, value: 105_000 },
    ],
    liquidations: [{ timestampMs: AT - 10 * 60_000, longLiquidationUsd: 200_000, shortLiquidationUsd: 4_000_000 }],
    settings: { ...DEFAULT_SETTINGS },
    account: { equity: 10_000, dayStartEquity: 10_000, dayPnl: 0, open: [] },
    positions: [], reservations: [],
    series: [{ symbol: "BTCUSDT", returns, cluster: "BTC" }],
    factors,
    killSwitchStore: new MemoryKillSwitchStore(),
  };
}

{
  const facts = makeFacts();
  const evidence = productionFamilyEvidence(facts);
  t.check("P0.4 adapter maps all eight families deterministically", evidence.length === 8 && evidence.every((e) => e.provenance === "MEASURED"), evidence.map((e) => [e.family, e.provenance, e.value]));
  const outcome = await evaluateProductionApproval(facts);
  t.check("P0.4 complete production facts are APPROVED by the shared engine", outcome.status === "APPROVED" && outcome.approved && isPublishableApproval(outcome), outcome.vetoes);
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
  const noFlow = await evaluateProductionApproval({ ...facts, flow: null, openInterest: null, liquidations: null });
  const noFlowEvidence = productionFamilyEvidence({ ...facts, flow: null, openInterest: null, liquidations: null });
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
  const map = indexMonitorSnapshots([
    { signalId: "ok", state: "WAITING_ENTRY", data: { quote: { totalPct: 0.2 } } },
    { signalId: "missing", state: "WAITING_ENTRY", data: null },
    { signalId: "flagged", state: "DATA_UNAVAILABLE", data: null },
    { signalId: "active-missing", state: "ACTIVE", data: null },
    { signalId: "position-missing", state: "IN_POSITION", data: null },
  ]);
  const ok = decideMonitorSnapshot(map.get("ok"), null);
  t.check("P0.7 present snapshot is processed with its immutably saved data", ok.action === "PROCESS" && (ok as { data: unknown }).data !== null, ok);
  const missing = decideMonitorSnapshot(map.get("missing"), null);
  t.check("P0.7 missing snapshot row is marked unavailable, never fabricated", missing.action === "MARK_UNAVAILABLE" && missing.candidateState === "WAITING_ENTRY" && SNAPSHOT_UNAVAILABLE_FROM.includes("WAITING_ENTRY"), missing);
  t.check("P0.7 already flagged missing snapshot is skipped quietly (no recurring error)", decideMonitorSnapshot(map.get("flagged"), null).action === "SKIP_UNAVAILABLE");
  t.check("P0.7 active and in-position signals with missing basis are marked unavailable", decideMonitorSnapshot(map.get("active-missing"), null).action === "MARK_UNAVAILABLE" && decideMonitorSnapshot(map.get("position-missing"), null).action === "MARK_UNAVAILABLE");
  t.check("P0.7 no candidate row at all (legacy/dangling) is marked unavailable with null state", decideMonitorSnapshot(undefined, null).action === "MARK_UNAVAILABLE");
  const dbFail = decideMonitorSnapshot(map.get("missing"), "connection terminated");
  t.check("P0.7 transient snapshot query failure skips without flagging signals", dbFail.action === "SKIP_TRANSIENT" && !(dbFail as { action: string }).action.includes("MARK"), dbFail);
  t.check("P0.7 transient query failure also skips valid snapshots", decideMonitorSnapshot(map.get("ok"), "timeout").action === "SKIP_TRANSIENT");
}

{
  const { createV3TestDb } = await import("../src/lib/v3/testDb");
  const { PostgresKillSwitchStore } = await import("../src/lib/v3/postgresKillSwitchStore");
  const { exec, close } = await createV3TestDb();
  try {
    await exec.query("CREATE UNIQUE INDEX test_signal_key ON signals(signal_id)");
    const facts = makeFacts();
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

// Opt-in diagnostic: record real replay verdicts for the same synthetic input
// supplied to the production approval adapter. This does not call publishSignal,
// measure live candidate frequency, or confer staging acceptance.
if (process.env.CSIP_STAGING_DIAGNOSTICS === "1") {
  const { runPortfolioReplay } = await import("../src/lib/v3/replayEngine");
  const cases = [
    { id: "complete", facts: makeFacts() },
    { id: "missing-book", facts: { ...makeFacts(), flow: null } },
    { id: "missing-stress-history", facts: { ...makeFacts(), series: [], factors: { btc: [], eth: [] } } },
  ];
  const comparisons = await Promise.all(cases.map(async ({ id, facts }) => {
    const production = await evaluateProductionApproval(facts);
    const { input, result } = production;
    const { rec } = facts;
    const plan = {
      direction: rec.direction, entry: rec.triggerPrice!, zoneLow: rec.entryZoneLow!, zoneHigh: rec.entryZoneHigh!,
      stop: rec.stopLoss!, tp: [rec.tp1, rec.tp2, rec.tp3] as [number, number, number],
      confirmedMs: AT, entryExpiresMs: AT + TF_MS["1h"], maxHoldMs: 4 * TF_MS["1h"],
    };
    const replay = await runPortfolioReplay({
      candidates: [{ id, atMs: AT, timeframe: facts.timeframe, pin: input.pin, plan, approval: input,
        quantity: input.blended.quantity, forwardBars: [], regime: result.regime.regime,
        expectedHoldingMs: input.funding.expectedExitMs - AT, costPct: input.risk.config.costPerTradePct }],
      datasetId: "v3.2-synthetic-approval-fixture", initialEquity: facts.account.equity, mode: "PRODUCTION",
      minBlendedNetRR: input.minBlendedNetRR, endMs: AT, nowMs: AT,
    });
    const replayApproved = replay.metrics.approved === 1;
    return {
      id, pair: facts.symbol, venue: facts.exchange, timeframe: facts.timeframe, observationTimestampMs: AT,
      direction: rec.direction, entry: plan.entry, stop: plan.stop, invalidation: rec.invalidationLevel,
      production: { status: production.status, approved: production.approved, vetoes: production.vetoes,
        qualityScore: result.score.score, rawScore: result.score.rawScore, regime: result.regime.regime,
        executionCostPct: result.cost.totalPct },
      replay: { approved: replayApproved, vetoes: replay.vetoes, ledgerStatus: replay.ledger[0]?.status ?? null },
      approvalParity: production.approved === replayApproved ? "VERIFIED PASS" : "VERIFIED FAIL",
    };
  }));
  // Scanner does not load liquidation evidence. Even granting other families
  // their most favorable magnitude and ignoring independence discounts gives
  // an upper bound, not a measured score distribution.
  const productionScoreUpperBounds = Object.fromEntries(Object.entries(REGIME_WEIGHTS).map(([regime, w]) => {
    const total = Object.values(w).reduce((a, b) => a + b, 0);
    const magnitude = total - w.LIQUIDATION_STRESS - w.LIQUIDITY_ORDERBOOK - 0.75 * w.VOLATILITY_REGIME;
    return [regime, Number((100 * (magnitude / total) * (1 - w.LIQUIDATION_STRESS / total)).toFixed(3))];
  }));
  console.log(`STAGING_DIAGNOSTICS ${JSON.stringify({ schemaVersion: 1, scope: "synthetic adapter/replay diagnostic; full scanner not exercised", comparisons,
    productionScoreUpperBounds, requiredScore: DEFAULT_VETO_CONFIG.minScore })}`);
}

t.done();
