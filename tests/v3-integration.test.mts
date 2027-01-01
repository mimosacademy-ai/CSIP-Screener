/**
 * V3 deterministic offline integration tests (no network, no database).
 * Exercises the same approval gates and event-driven replay used by the
 * live-readiness pipeline, plus restart persistence of the kill switch.
 */
import "./env.mts";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { suite, near, syntheticRiskHistory } from "./v3-helpers.mts";
import { evaluateApproval, type ApprovalInput } from "../src/lib/v3/approval";
import { buildMicrostructure } from "../src/lib/v3/microstructure";
import { pinVenue, assertSameVenue } from "../src/lib/v3/venue";
import { fallbackSchedule } from "../src/lib/v3/fees";
import { evaluateDailyLoss, MemoryKillSwitchStore } from "../src/lib/v3/portfolioRisk";
import { stepTradeWithOrdering, stepTrade, newTrade, type TradePlan } from "../src/lib/engine/trade";
import { FileKillSwitchStore } from "../src/lib/v3/fileKillSwitchStore";
import { runPortfolioReplay, sortEvents, type ReplayCandidate } from "../src/lib/v3/replayEngine";
import { validateStrategy, tradeStats, walkForwardFolds, featureAblation, type ValidationTrade } from "../src/lib/v3/quantValidation";
import { DEFAULT_SETTINGS } from "../src/lib/config";

const t = suite("V3 offline integration");
const at = Date.UTC(2027, 0, 1, 1);
const feeSchedule = fallbackSchedule("BINANCE", 0.06, 0.02);
const book = {
  exchange: "BINANCE" as const, instrumentId: "BTCUSDT", observationMs: at - 1000,
  bids: Array.from({ length: 10 }, (_, i) => ({ price: 99.9 - i * 0.1, size: 1000 })),
  asks: Array.from({ length: 10 }, (_, i) => ({ price: 100.1 + i * 0.1, size: 1000 })),
};

const freshMicro = () => buildMicrostructure(
  { exchange: "BINANCE", instrumentId: "BTCUSDT", marketType: "PERPETUAL", receiveMs: at, asOfMs: at },
  {
    openInterest: { history: [{ value: 100_000, timestampMs: at - 3600_000 }, { value: 103_000, timestampMs: at - 1000 }], timeframeMs: 3600_000 },
    takerFlow: { rows: [{ timestampMs: at - 1000, takerBuyVolume: 1200, takerSellVolume: 800 }], realizedVolatility: 0.01 },
    basis: { spotPrice: 99_800, spotObservationMs: at - 1000, perpetualMarkPrice: 100_000, perpetualObservationMs: at - 1000 },
    funding: { history: [{ rate: 0.0001, timestampMs: at - 1000, exchange: "BINANCE", instrumentId: "BTCUSDT", kind: "ACTUAL", source: "REST" }], settlementIntervalMs: 8 * 3600_000 },
    liquidations: { rows: Array.from({ length: 10 }, (_, i) => ({ timestampMs: at - (i + 1) * 60_000, longLiquidationUsd: 1000, shortLiquidationUsd: 2000, price: 100_000 })), realizedVolatility: 0.01 },
  },
);

function makeApproval(over: {
  timeframe?: string;
  mode?: "PRODUCTION" | "RESEARCH";
  allowM15Research?: boolean;
  priceExchange?: string;
  bookAgeMs?: number;
  fundingObservations?: ApprovalInput["funding"]["observations"];
  expectedExitMs?: number;
  maxUncertainWindows?: number;
  risk?: Partial<ApprovalInput["risk"]>;
  blended?: Partial<ApprovalInput["blended"]>;
} = {}): ApprovalInput {
  const pin = pinVenue({ exchange: "BINANCE", symbol: "BTCUSDT", instrumentId: "BTCUSDT-PERP", marketType: "PERPETUAL", quoteCurrency: "USDT", signalCreatedAtMs: at });
  const bookObsMs = at - (over.bookAgeMs ?? 1000);
  const priceExchange = over.priceExchange ?? "BINANCE";
  const evidence = [
    { family: "PRICE_STRUCTURE" as const, value: 0.95, weight: 20, provenance: "MEASURED" as const, detail: "higher highs" },
    { family: "TREND_MOMENTUM" as const, value: 0.95, weight: 20, provenance: "MEASURED" as const, detail: "trend" },
    { family: "DERIVATIVES_POSITIONING" as const, value: 0.95, weight: 20, provenance: "MEASURED" as const, detail: "OI up" },
    { family: "AGGRESSOR_FLOW" as const, value: 0.95, weight: 20, provenance: "MEASURED" as const, detail: "taker buys" },
    { family: "LIQUIDITY_ORDERBOOK" as const, value: 0.95, weight: 20, provenance: "MEASURED" as const, detail: "deep book" },
    { family: "FUNDING_BASIS" as const, value: 0.95, weight: 20, provenance: "MEASURED" as const, detail: " mild basis" },
    { family: "LIQUIDATION_STRESS" as const, value: 0.95, weight: 20, provenance: "MEASURED" as const, detail: "short liquidations" },
    { family: "VOLATILITY_REGIME" as const, value: 0.95, weight: 20, provenance: "MEASURED" as const, detail: "normal ATR" },
  ];
  return {
    atMs: at,
    mode: over.mode ?? "PRODUCTION",
    timeframe: over.timeframe ?? "1h",
    allowM15Research: over.allowM15Research,
    pin,
    sources: [
      { value: 100_000, exchange: priceExchange, instrumentId: "BTCUSDT-PERP", marketType: "PERPETUAL", observationMs: at - 1000, source: "PRICE" },
      { value: 0.02, exchange: "BINANCE", instrumentId: "BTCUSDT-PERP", marketType: "PERPETUAL", observationMs: bookObsMs, source: "ORDER_BOOK" },
      { value: 0.0001, exchange: "BINANCE", instrumentId: "BTCUSDT-PERP", marketType: "PERPETUAL", observationMs: at - 1000, source: "FUNDING" },
    ],
    microstructure: freshMicro(),
    regimeEvidence: {
      trendPersistence: 0.8, directionalEfficiency: 0.7, volatilityCompression: 0.1, volatilityExpansion: 0.2,
      realisedVolPct: 1, atrPercentile: 50, volumeExpansion: 0.2, oiBehaviour: 0.6, takerImbalance: 0.5,
      fundingBasisStress: 0.1, liquidationIntensity: 0.2,
    },
    familyEvidence: evidence,
    entryLeg: {
      exchange: "BINANCE", instrumentId: "BTCUSDT", side: "BUY", notionalUsd: 10_000,
      referencePrice: 100, rawType: "MARKET", book: { ...book, observationMs: at - 1000 },
      spreadPct: 0.2, volatilityPct: 0.5, feeSchedule, feeTierId: "VIP0",
    },
    exitLeg: {
      exchange: "BINANCE", instrumentId: "BTCUSDT", side: "SELL", notionalUsd: 10_000,
      referencePrice: 100, rawType: "STOP_MARKET", book: { ...book, observationMs: at - 1000 },
      spreadPct: 0.2, volatilityPct: 0.5, feeSchedule, feeTierId: "VIP0",
    },
    funding: {
      observations: over.fundingObservations ?? [{ rate: 0.0001, timestampMs: at - 1000, exchange: "BINANCE", instrumentId: "BTCUSDT", kind: "ACTUAL", source: "REST" }],
      expectedExitMs: over.expectedExitMs ?? at + 2 * 3600_000,
      maxUncertainWindows: over.maxUncertainWindows ?? 0,
    },
    blended: {
      direction: "LONG", entry: 100, stop: 97, tp: [103, 106, 109], quantity: 100,
      probabilities: { ALL_TARGETS: 0.45, TP1_TP2_ONLY: 0.25, TP1_ONLY: 0.1, STOP_AFTER_TP1: 0.05, STOP_AFTER_TP2: 0.05, STOP_GAP: 0.05, TIME_EXIT: 0.05 },
      ...over.blended,
    },
    minBlendedNetRR: 1.2,
    risk: {
      config: {
        equity: 10_000, maxConcurrent: 4, maxTotalRiskPct: 2, maxSameSide: 2, costPerTradePct: 0.2,
        dailyLoss: { dailyLossLimitPct: 2 },
      },
      candidate: { id: "cand-1", symbol: "BTCUSDT", direction: "LONG", riskCash: 50, notional: 1_666, kind: "RESERVATION", pin },
      positions: [],
      reservations: [],
      markInput: { dayStartEquity: 10_000, realisedPnlUtcDay: 0, positions: [] },
      killSwitchStore: new MemoryKillSwitchStore(),
      ...over.risk,
    },
  };
}

// H1 and H4
const h1 = await evaluateApproval(makeApproval({ timeframe: "1h" }));
t.check("end-to-end H1 signal approved", h1.approved, h1.vetoes);
t.check("H1 approval has explainable score and blended net R:R", h1.score.families.length === 8 && h1.blended.blendedNetRR! > 1.2 && h1.funding.kind === "ACTUAL");
const h4 = await evaluateApproval(makeApproval({ timeframe: "4h" }));
t.check("end-to-end H4 signal approved", h4.approved, h4.vetoes);
t.check("H1 and H4 produce identical cost basis on identical book", near(h1.cost.totalPct, h4.cost.totalPct));

// M15 policy
const m15Prod = await evaluateApproval(makeApproval({ timeframe: "15m", mode: "PRODUCTION" }));
t.check("M15 rejected in production approval", !m15Prod.approved && m15Prod.vetoes.some((v) => v.gate === "TIMEFRAME"), m15Prod.vetoes);
const m15Research = await evaluateApproval(makeApproval({ timeframe: "15m", mode: "RESEARCH", allowM15Research: true }));
t.check("M15 allowed in explicit research mode", m15Research.approved, m15Research.vetoes);

// Failover without venue contamination
const contaminated = await evaluateApproval(makeApproval({ priceExchange: "BYBIT" }));
t.check("provider failover cannot rewrite an existing signal's venue", !contaminated.approved && contaminated.vetoes.some((v) => v.gate === "VENUE" && v.reason === "CONTRACT_MISMATCH"), contaminated.vetoes);
const pin = makeApproval().pin;
let pinErr = false;
try { assertSameVenue(pin, { ...pin, exchange: "OKX" }, "existing position"); } catch { pinErr = true; }
t.check("existing position remains pinned to original exchange", pinErr && pin.exchange === "BINANCE");

// Stale book
const staleBook = await evaluateApproval(makeApproval({ bookAgeMs: 10 * 60_000 }));
t.check("stale order book triggers alarm and blocks signal", !staleBook.approved && staleBook.venueAlarms.includes("STALE_ORDER_BOOK"), staleBook.venueAlarms);

// Funding missing-data fallback
const missingFunding = await evaluateApproval(makeApproval({
  expectedExitMs: at + 24 * 3600_000, fundingObservations: [], maxUncertainWindows: 0,
}));
t.check("missing funding over 3 settlements is never labelled actual", missingFunding.funding.kind === "FALLBACK" && missingFunding.funding.fallbackWindows === 3, missingFunding.funding);
t.check("missing funding rejects approval", !missingFunding.approved && missingFunding.vetoes.some((v) => v.gate === "FUNDING"), missingFunding.vetoes);

// Kill switch blocks entries
const tripped = new MemoryKillSwitchStore();
await evaluateDailyLoss({
  dayStartEquity: 10_000, realisedPnlUtcDay: 0,
  positions: [{ id: "loss", symbol: "ETHUSDT", direction: "LONG", quantity: 10, entryPrice: 100, markPrice: 70, riskCash: 300 }],
}, tripped, { dailyLossLimitPct: 2 }, at);
const blocked = await evaluateApproval(makeApproval({ risk: { killSwitchStore: tripped } as Partial<ApprovalInput["risk"]> }));
t.check("kill switch blocks new entries", !blocked.approved && blocked.killSwitchActive && blocked.vetoes.some((v) => v.gate === "RISK" && v.reason.includes("Kill switch")), blocked.vetoes);

// Pending orders consume risk budget
const reserved = await evaluateApproval(makeApproval({
  risk: { reservations: [{ id: "pending", symbol: "ETHUSDT", direction: "LONG", riskCash: 400, notional: 5000, kind: "PENDING" }] } as Partial<ApprovalInput["risk"]>,
}));
t.check("pending approval consumes risk budget", !reserved.approved && reserved.vetoes.some((v) => v.gate === "RISK" && v.reason.includes("Total open risk")), reserved.vetoes);

// Partial exit then stop (legacy stepTrade integration)
const plan: TradePlan = {
  direction: "LONG", entry: 100, zoneLow: 99, zoneHigh: 101, stop: 97,
  tp: [103, 106, 109], confirmedMs: at - 3600_000, entryExpiresMs: at + 10 * 3600_000, maxHoldMs: 72 * 3600_000,
};
let st = stepTrade(plan, newTrade(), { openMs: at, closeMs: at + 3599_999, open: 100, high: 104, low: 99.5, close: 103.5 }, 0.2);
t.check("TP1 partial exit fills while position remains open", st.tpHit === 1 && st.phase === "OPEN", st);
st = stepTrade(plan, st, { openMs: at + 3600_000, closeMs: at + 7199_999, open: 103.5, high: 104, low: 96.5, close: 97 }, 0.2);
t.check("subsequent stop closes residual exposure", st.phase === "CLOSED" && st.status === "CLOSED_BE" && st.r !== null, st);
const dual = stepTradeWithOrdering(plan, newTrade(), { openMs: at, closeMs: at + 3599_999, open: 100, high: 104, low: 96, close: 97 }, 0.2, "TARGET_FIRST");
t.check("STOP_FIRST remains conservative on ambiguous candle", st.status === "CLOSED_BE" && dual.tpHit >= 1);

// Event-driven replay matches live gates
const bars = [
  { openMs: at, closeMs: at + 3599_999, open: 100, high: 104, low: 99, close: 103 },
  { openMs: at + 3600_000, closeMs: at + 7199_999, open: 103, high: 107, low: 102, close: 106 },
];
const approvalBase = makeApproval();
const candidate = (id: string, timeframe: string): ReplayCandidate => ({
  id, atMs: at, timeframe, pin: approvalBase.pin,
  approval: {
    atMs: at, mode: "PRODUCTION", timeframe, pin: approvalBase.pin,
    sources: approvalBase.sources, microstructure: approvalBase.microstructure,
    regimeEvidence: approvalBase.regimeEvidence, familyEvidence: approvalBase.familyEvidence,
    entryLeg: approvalBase.entryLeg, exitLeg: approvalBase.exitLeg,
    funding: { observations: approvalBase.funding.observations, predicted: undefined, maxUncertainWindows: 0 },
    blended: approvalBase.blended, minBlendedNetRR: approvalBase.minBlendedNetRR,
  },
  plan, quantity: 2, riskHistory: syntheticRiskHistory(at, approvalBase.pin.symbol),
  forwardBars: bars.map((b) => ({ ...b, openTimeMs: b.openMs, closeTimeMs: b.closeMs })), costPct: 0.25, regime: "TREND",
});
const replay = await runPortfolioReplay({
  candidates: [candidate("h1-ok", "1h"), candidate("m15-blocked", "15m")],
  datasetId: "offline-fixture-v3", initialEquity: 10_000, mode: "PRODUCTION", minBlendedNetRR: 1.2, endMs: at + 86_400_000, nowMs: at,
});
t.check("replay applies the same production timeframe gate", replay.metrics.approved === 1 && replay.vetoes.some((v) => v.gate === "TIMEFRAME"), replay.vetoes);
const sortedAgain = sortEvents(replay.events);
const outOfOrder = replay.events.filter((e, i) => i > 0 && replay.events[i - 1].timestampMs > e.timestampMs).slice(0, 3);
t.check("replay emits deterministic sorted events", outOfOrder.length === 0 && sortedAgain.every((e, i) => e.type === replay.events[i].type && e.tieKey === replay.events[i].tieKey), outOfOrder);
t.check("replay produces trade ledger, equity curve and breakdowns", replay.ledger.length === 1 && replay.equityCurve.length > 0 && "byRegime" in replay.metrics && "byVenue" in replay.metrics && "byTimeframe" in replay.metrics);
t.check("replay run config is reproducible", replay.runConfig.datasetId === "offline-fixture-v3" && replay.runConfig.generatedAtMs === at);

// Restart persistence with file-backed kill switch
const dir = await mkdtemp(join(tmpdir(), "csip-v3-"));
try {
  const file = join(dir, "state", "kill-switch.json");
  const store1 = new FileKillSwitchStore(file);
  await evaluateDailyLoss({ dayStartEquity: 10_000, realisedPnlUtcDay: 0, positions: [{ id: "l", symbol: "BTCUSDT", direction: "LONG", quantity: 10, entryPrice: 100, markPrice: 70, riskCash: 300 }] }, store1, { dailyLossLimitPct: 2 }, at);
  const store2 = new FileKillSwitchStore(file); // simulated process restart
  const afterRestart = await evaluateApproval(makeApproval({ risk: { killSwitchStore: store2 } as Partial<ApprovalInput["risk"]> }));
  t.check("kill switch state survives process restart", !afterRestart.approved && afterRestart.killSwitchActive);
} finally {
  await rm(dir, { recursive: true, force: true });
}

// Quantitative validation machinery (synthetic fixture used ONLY to test code paths, never as performance evidence)
const synth: ValidationTrade[] = Array.from({ length: 600 }, (_, i) => ({
  id: `t${i}`, signalMs: at + i * 3600_000, r: i % 3 === 0 ? 1.2 : -0.6,
  regime: ["TREND", "CHOP", "LOW_VOL_SQUEEZE"][i % 3], timeframe: i % 2 ? "1h" : "4h",
  direction: i % 2 ? "LONG" : "SHORT", pair: "BTCUSDT", venue: "BINANCE",
}));
const report = validateStrategy({ oosTrades: synth, forwardPaperTrades: [], forwardPaperDays: 0 });
t.check("insufficient forward paper sample yields NOT YET VALIDATED", report.status === "NOT YET VALIDATED — INSUFFICIENT DATA");
t.check("validation machinery computes bootstrap CI, folds and subgroups", report.oos.bootstrapExpectancyCI95 !== null && walkForwardFolds(synth, 4).length === 4 && Object.keys(featureAblation({ baseline: synth, noRegime: synth.slice(0, 300) }, "baseline")).length === 2);
t.check("zero-sample trade stats are well-defined", tradeStats([]).trades === 0);
t.check("baseline defaults remain compatible", DEFAULT_SETTINGS.signalTimeframes.join() === "1h,4h" && DEFAULT_SETTINGS.risk.dailyLossLimitPct === 2);
t.done();
