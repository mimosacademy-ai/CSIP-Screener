/** V3.1 P0-H: deterministic multi-position replay consistency, real-adapter fees, no look-ahead. */
import "./env.mts";
import { suite, near, syntheticRiskHistory } from "./v3-helpers.mts";
import { runPortfolioReplay, type ReplayCandidate } from "../src/lib/v3/replayEngine";
import { validateStrategy, tradeStats, type ValidationTrade } from "../src/lib/v3/quantValidation";
import { VenueFeeProvider } from "../src/lib/providers/venueFees";
import { createBinanceV3Adapter } from "../src/lib/providers/v3Exchange";
import { quoteExecutionLeg } from "../src/lib/v3/executionV3";
import { pinVenue } from "../src/lib/v3/venue";
import { MemoryKillSwitchStore } from "../src/lib/v3/portfolioRisk";
import type { ApprovalInput } from "../src/lib/v3/approval";

const t = suite("V3.1 replay and quant consistency");
const at = Date.UTC(2027, 0, 1, 1);
const H = 3_600_000;
const fees = new VenueFeeProvider({ now: () => at, accountTiers: { BINANCE: { tierId: "VIP3", makerPct: 0.012, takerPct: 0.036 } } });
const schedule = fees.load({ exchange: "BINANCE", accountTierId: "VIP3" }).schedule;
const book = {
  exchange: "BINANCE" as const, instrumentId: "BTCUSDT-PERP", observationMs: at - 1000,
  bids: Array.from({ length: 10 }, (_, i) => ({ price: 99.9 - i * 0.1, size: 1000 })),
  asks: Array.from({ length: 10 }, (_, i) => ({ price: 100.1 + i * 0.1, size: 1000 })),
};
const pin = pinVenue({ exchange: "BINANCE", symbol: "BTCUSDT", instrumentId: "BTCUSDT-PERP", marketType: "PERPETUAL", quoteCurrency: "USDT", signalCreatedAtMs: at });

// Real adapter payload drives the execution quote used in replay cost
const adapter = createBinanceV3Adapter({
  now: () => at,
  transport: async () => ({ E: at - 1000, bids: book.bids.map((b) => [String(b.price), String(b.size)]), asks: book.asks.map((a) => [String(a.price), String(a.size)]) }),
});
const obsBook = await adapter.getOrderBook({ symbol: "BTCUSDT" });
const quote = quoteExecutionLeg({
  exchange: "BINANCE", instrumentId: "BTCUSDT-PERP", side: "BUY", notionalUsd: 10_000,
  referencePrice: 100, rawType: "MARKET", book: { ...book, bids: obsBook.bids, asks: obsBook.asks },
  feeSchedule: schedule, feeTierId: "VIP3", atMs: at,
});
t.check("real adapter book flows into execution quote with actual fee", quote.provenance === "OBSERVED_BOOK" && quote.fee.provenance === "ACTUAL" && near(quote.fee.ratePct, 0.036));

const makeApproval = (ts: number): Omit<ApprovalInput, "atMs" | "risk" | "funding"> & { funding: Omit<ApprovalInput["funding"], "expectedExitMs"> } => ({
  mode: "PRODUCTION", timeframe: "1h", pin,
  sources: [
    { value: 100_000, exchange: "BINANCE", instrumentId: "BTCUSDT-PERP", marketType: "PERPETUAL", observationMs: ts - 1000, source: "PRICE" },
    { value: 0.02, exchange: "BINANCE", instrumentId: "BTCUSDT-PERP", marketType: "PERPETUAL", observationMs: ts - 1000, source: "ORDER_BOOK" },
    { value: 0.0001, exchange: "BINANCE", instrumentId: "BTCUSDT-PERP", marketType: "PERPETUAL", observationMs: ts - 1000, source: "FUNDING" },
  ],
  microstructure: null,
  regimeEvidence: { trendPersistence: 0.8, directionalEfficiency: 0.7, volatilityCompression: 0.1, volatilityExpansion: 0.2, realisedVolPct: 1, atrPercentile: 50, volumeExpansion: 0.2, oiBehaviour: 0.6, takerImbalance: 0.5, fundingBasisStress: 0.1, liquidationIntensity: 0.2 },
  familyEvidence: [
    { family: "PRICE_STRUCTURE", value: 0.9, weight: 20, provenance: "MEASURED", detail: "x" },
    { family: "TREND_MOMENTUM", value: 0.9, weight: 20, provenance: "MEASURED", detail: "x" },
    { family: "DERIVATIVES_POSITIONING", value: 0.9, weight: 20, provenance: "MEASURED", detail: "x" },
    { family: "AGGRESSOR_FLOW", value: 0.9, weight: 20, provenance: "MEASURED", detail: "x" },
    { family: "LIQUIDITY_ORDERBOOK", value: 0.9, weight: 20, provenance: "MEASURED", detail: "x" },
    { family: "FUNDING_BASIS", value: 0.9, weight: 20, provenance: "MEASURED", detail: "x" },
    { family: "LIQUIDATION_STRESS", value: 0.9, weight: 20, provenance: "MEASURED", detail: "x" },
    { family: "VOLATILITY_REGIME", value: 0.9, weight: 20, provenance: "MEASURED", detail: "x" },
  ],
  entryLeg: { exchange: "BINANCE", instrumentId: "BTCUSDT-PERP", side: "BUY", notionalUsd: 10_000, referencePrice: 100, rawType: "MARKET", book, feeSchedule: schedule, feeTierId: "VIP3", atMs: at },
  exitLeg: { exchange: "BINANCE", instrumentId: "BTCUSDT-PERP", side: "SELL", notionalUsd: 10_000, referencePrice: 100, rawType: "STOP_MARKET", book, feeSchedule: schedule, feeTierId: "VIP3", atMs: at },
  funding: { observations: [{ rate: 0.0001, timestampMs: at - 1000, exchange: "BINANCE", instrumentId: "BTCUSDT-PERP", kind: "ACTUAL", source: "REST" }], maxUncertainWindows: 0 },
  blended: { direction: "LONG", entry: 100, stop: 97, tp: [103, 106, 109], quantity: 100, probabilities: { ALL_TARGETS: 0.45, TP1_TP2_ONLY: 0.25, TP1_ONLY: 0.1, STOP_AFTER_TP1: 0.05, STOP_AFTER_TP2: 0.05, STOP_GAP: 0.05, TIME_EXIT: 0.05 } },
  minBlendedNetRR: 1.2,
});

const plan = { direction: "LONG" as const, entry: 100, zoneLow: 99, zoneHigh: 101, stop: 97, tp: [103, 106, 109] as [number, number, number], confirmedMs: at, entryExpiresMs: at + 3 * H, maxHoldMs: 7 * 86_400_000 };
const cand = (id: string, offsetMs: number, futureBars: ReplayCandidate["forwardBars"]): ReplayCandidate => ({
  id, atMs: at + offsetMs, timeframe: "1h", pin, approval: makeApproval(at + offsetMs), plan, quantity: 2,
  riskHistory: syntheticRiskHistory(at + offsetMs, pin.symbol),
  costPct: quote.fee.ratePct / 100, regime: "TRENDING", expectedHoldingMs: 2 * H, forwardBars: futureBars,
});
const bar = (t0: number, high: number, low: number, close: number) => ({ openTimeMs: t0, closeTimeMs: t0 + H, open: 100, high, low, close, volume: 1000 });

const baseArgs = { datasetId: "v3.1-replay-consistency", initialEquity: 10_000, mode: "PRODUCTION" as const, minBlendedNetRR: 1.2, endMs: at + 10 * H, killSwitchStore: new MemoryKillSwitchStore() };
const multi = await runPortfolioReplay({
  ...baseArgs,
  candidates: [
    cand("c1", 0, [bar(at, 110, 99, 109.5)]),
    cand("c2", H, [bar(at + H, 110, 99, 109.5)]),
    cand("c3", 2 * H, [bar(at + 2 * H, 110, 99, 109.5)]),
  ],
});
const timedEvents = multi.events.filter((e) => typeof e.timestampMs === "number");
t.check("multi-position replay produces deterministic ordered events", timedEvents.every((e, i) => i === 0 || timedEvents[i - 1].timestampMs <= e.timestampMs));
t.check("multi-position replay records all three venue-pinned candidates", new Set(multi.ledger.map((r) => r.venue)).size === 1 && multi.ledger.length === 3, multi.ledger.length);

// No look-ahead: earlier candidate only sees bars after its own timestamp
const firstOnly = await runPortfolioReplay({ ...baseArgs, candidates: [cand("c1", 0, [bar(at, 110, 99, 109.5)])] });
const sameFirst = multi.ledger.find((r) => r.id === "c1");
const singleFirst = firstOnly.ledger.find((r) => r.id === "c1");
t.check("earlier trade identical when later candidates are removed (no look-ahead)", JSON.stringify(sameFirst) === JSON.stringify(singleFirst));
const repeated = await runPortfolioReplay({ ...baseArgs, candidates: [
  cand("c1", 0, [bar(at, 110, 99, 109.5)]),
  cand("c2", H, [bar(at + H, 110, 99, 109.5)]),
  cand("c3", 2 * H, [bar(at + 2 * H, 110, 99, 109.5)]),
] });
t.check("replay is deterministic across identical runs", JSON.stringify(multi.ledger) === JSON.stringify(repeated.ledger));
const overlap = await runPortfolioReplay({ ...baseArgs, candidates: [
  cand("prior", 0, [bar(at, 110, 99, 109.5)]),
  cand("overlap", H / 2, []),
] });
t.check("a future candle cannot free the current reservation or same-symbol slot", overlap.decisions[1]?.status === "REJECTED" &&
  overlap.vetoes.some((v) => v.id === "overlap" && v.reason.includes("One position per pair")), overlap.vetoes);

// Venue fee difference propagates into replay costs
const publicSchedule = fees.load({ exchange: "BINANCE", accountTierId: "UNKNOWN" }).schedule;
const quotePublic = quoteExecutionLeg({ exchange: "BINANCE", instrumentId: "BTCUSDT-PERP", side: "BUY", notionalUsd: 10_000, referencePrice: 100, rawType: "MARKET", book, feeSchedule: publicSchedule, atMs: at });
t.check("unknown tier costs more than VIP3 on the same book", quotePublic.fee.ratePct > quote.fee.ratePct);

// Quant machinery consistent with replay ledger (not performance evidence)
const vt: ValidationTrade[] = multi.ledger.map((r) => ({
  id: r.id, signalMs: r.signalMs, exitMs: r.exitMs ?? undefined, r: r.r,
  netPnl: r.netPnl, regime: r.regime, timeframe: r.timeframe, direction: r.direction,
  pair: r.symbol, venue: r.venue, liquidityTier: "DEEP",
}));
const stats = tradeStats(vt);
const validation = validateStrategy({ oosTrades: vt, forwardPaperTrades: [], forwardPaperDays: 0 });
t.check("validation machinery consumes replay ledger consistently", stats.trades === 3 && validation.status === "NOT YET VALIDATED — INSUFFICIENT DATA", validation.status);
