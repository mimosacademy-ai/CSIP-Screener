/** V3 rate governance, scanner performance, venue pinning and timeframe policy. */
import "./env.mts";
import { suite, near } from "./v3-helpers.mts";
import { RequestGovernor, classifyFailure, DEFAULT_GOVERNOR_CONFIG } from "../src/lib/v3/rateGovernance";
import { BoundedCache, RequestDeduplicator, scanPooled, benchmarkWorkload } from "../src/lib/v3/scannerPerformance";
import { pinVenue, sameVenue, assertSameVenue, checkVenueConsistency, evaluateVenueHealth, isVenueSnapshotReady, isValidTopOfBook, parseMonitorMaxSpreadPct } from "../src/lib/v3/venue";
import { checkTimeframe, filterTimeframes, settingsViolateProductionTimeframePolicy, productionSignalTimeframes } from "../src/lib/v3/timeframePolicy";
import { DEFAULT_SETTINGS } from "../src/lib/config";

const t = suite("V3 operations, venue pinning and timeframe policy");

// Rate governance
t.check("HTTP 418 classified as IP ban", classifyFailure(418) === "IP_BAN_418");
t.check("HTTP 429 and Bybit too-frequent classified", classifyFailure(429) === "RATE_LIMIT_429" && classifyFailure(403, "too frequent") === "RATE_LIMIT_429");
const gov = new RequestGovernor({ circuitFailureThreshold: 3 }, () => 0.5);
const now = Date.UTC(2027, 0, 1);
t.check("budget permits initial requests", gov.decide("BINANCE", "klines", 10, now).allow);
gov.begin("BINANCE", "klines", 10);
t.check("failure classification updates cooldown", gov.complete("BINANCE", { ok: false, status: 429, retryAfterMs: 3000 }, now) === "RATE_LIMIT_429");
t.check("cooldown blocks immediate retry", !gov.decide("BINANCE", "klines", 1, now + 100).allow);
const cls = gov.complete("BYBIT", { ok: false, status: 418 }, now);
t.check("418 opens circuit and imposes long cooldown", cls === "IP_BAN_418" && gov.state("BYBIT").circuit === "OPEN" && gov.state("BYBIT").cooldownUntilMs - now >= DEFAULT_GOVERNOR_CONFIG.base418CooldownMs);
t.check("steady 418 ban is not re-probed repeatedly", !gov.decide("BYBIT", "klines", 1, now + 60_000).allow);
for (let i = 0; i < 4; i++) {
  const at = now + i * 1000;
  gov.begin("OKX", "ticker", 1);
  gov.complete("OKX", { ok: false, status: 500 }, at);
}
t.check("repeated failures open the circuit", gov.state("OKX").circuit === "OPEN");
t.check("recovery probe allowed only after circuit cooldown", gov.decide("OKX", "ticker", 1, gov.state("OKX").cooldownUntilMs + 1).allow);
gov.begin("OKX", "ticker", 1);
t.check("only one recovery probe in flight", !gov.decide("OKX", "ticker", 1, gov.state("OKX").cooldownUntilMs + 2).allow);
gov.complete("OKX", { ok: true });
t.check("successful probe closes circuit and resets failure streak", gov.state("OKX").circuit === "CLOSED" && gov.state("OKX").consecutiveFailures === 0 && gov.healthScore("OKX") > 0);
const weighted = new RequestGovernor({ venueWeightPerMinute: 50, endpointLimits: { klines: 5 } }, () => 0);
t.check("endpoint-specific weight limits enforced", weighted.decide("GATE", "klines", 6, now).allow === false);

// Cache, dedup, bounded concurrency
let clock = 1000;
const cache = new BoundedCache<string, number>({ ttlMs: 100, maxEntries: 2, now: () => clock });
cache.set("a", 1); cache.set("b", 2);
const hit = cache.get("a");
cache.set("c", 3);
t.check("cache hits and LRU eviction", hit === 1 && cache.size === 2 && cache.stats.evictions >= 1);
clock += 101;
t.check("TTL expiry removes entries", cache.get("c") === undefined);
const dedup = new RequestDeduplicator<string, number>({ ttlMs: 10_000, maxEntries: 10 });
let loads = 0;
const load = async () => { loads++; await new Promise((r) => setTimeout(r, 20)); return 42; };
const [d1, d2, d3] = await Promise.all([dedup.get("same", load), dedup.get("same", load), dedup.get("same", load)]);
t.check("concurrent duplicate requests are deduplicated", loads === 1 && d1.value === 42 && d2.deduplicated && d3.deduplicated);
t.check("cached value reused with explicit invalidation", (await dedup.get("same", load)).fromCache && (dedup.invalidate("same"), (await dedup.get("same", load)).fromCache === false) && loads === 2);
const pool = await scanPooled([1, 2, 3, 4, 5, 6], 2, async (x) => { if (x === 3) throw new Error("boom"); return x * 2; });
t.check("bounded pool isolates errors and preserves deterministic order", pool.concurrency === 2 && pool.results[2] === undefined && pool.results[5] === 12 && pool.errors.length === 1);
const bench = await benchmarkWorkload({ label: "representative", tasks: 24, concurrency: 4, keys: 6 });
t.check("benchmark reports before/after request counts and cache reuse", bench.requests < bench.tasks && bench.cacheHits + bench.deduplicated > 0 && bench.errors === 0, bench);

// Strict venue pinning and health alarms
const pin = pinVenue({ exchange: "BINANCE", symbol: "BTCUSDT", instrumentId: "BTCUSDT-PERP", marketType: "PERPETUAL", quoteCurrency: "USDT", signalCreatedAtMs: 1000 });
const same = pinVenue({ exchange: "BINANCE", symbol: "BTCUSDT", instrumentId: "BTCUSDT-PERP", marketType: "PERPETUAL", quoteCurrency: "USDT", signalCreatedAtMs: 2000 });
t.check("identical venue/instrument pins match", sameVenue(pin, same));
const other = pinVenue({ exchange: "BYBIT", symbol: "BTCUSDT", instrumentId: "BTCUSDT-PERP", marketType: "PERPETUAL", signalCreatedAtMs: 2000 });
t.check("different exchange is rejected for existing position", !sameVenue(pin, other));
let threw = false;
try { assertSameVenue(pin, other, "position monitoring"); } catch { threw = true; }
t.check("assertSameVenue blocks cross-venue monitoring substitution", threw);
const mismatchedSources = checkVenueConsistency(pin, [
  { value: 100, exchange: "BYBIT", instrumentId: "BTCUSDT-PERP", marketType: "PERPETUAL", observationMs: 995, source: "PRICE" },
], { atMs: 1000 });
t.check("venue consistency alarms on contract/provider mismatch", mismatchedSources.includes("CONTRACT_MISMATCH"));
const spotPerpMix = checkVenueConsistency(pin, [
  { value: 100, exchange: "BINANCE", instrumentId: "BTCUSDT-PERP", marketType: "SPOT", observationMs: 990, source: "PRICE" },
  { value: 100.2, exchange: "BINANCE", instrumentId: "BTCUSDT-PERP", marketType: "PERPETUAL", observationMs: 990, source: "PRICE" },
], { atMs: 1000 });
t.check("spot/perpetual mixing alarmed", spotPerpMix.includes("CONTRACT_MISMATCH"));
const skew = checkVenueConsistency(pin, [
  { value: 100, exchange: "BINANCE", instrumentId: "BTCUSDT-PERP", marketType: "PERPETUAL", observationMs: 900_000, source: "PRICE" },
  { value: 100, exchange: "BINANCE", instrumentId: "BTCUSDT-PERP", marketType: "PERPETUAL", observationMs: 970_000, source: "PRICE" },
], { atMs: 1_000_000 });
t.check("cross-source timestamp skew alarmed", skew.includes("CROSS_SOURCE_SKEW"));
const health = evaluateVenueHealth("BINANCE", 1_000_000, {
  lastCandleMs: 1_000_000 - 20 * 60_000, lastBookMs: 1_000_000 - 60_000,
  lastFundingMs: 1_000_000 - 60_000, clockSkewMs: 300_000,
  spreadPct: 0.2, maxSpreadPct: 0.08, missingFamilies: ["cvd"],
});
t.check("venue health emits stale/clock/spread/missing alarms", health.status === "UNHEALTHY"
  && health.alarms.includes("STALE_CANDLE") && health.alarms.includes("CLOCK_SKEW")
  && health.alarms.includes("ABNORMAL_SPREAD") && health.alarms.includes("MISSING_MICROSTRUCTURE"), health.alarms);
t.check("healthy venue has no alarms", evaluateVenueHealth("BINANCE", 1_000_000, { lastCandleMs: 999_000, lastBookMs: 999_990, lastFundingMs: 900_000 }).status === "HEALTHY");
const missingBook = evaluateVenueHealth("BINANCE", 1_000_000, {
  lastBookMs: null, missingFamilies: ["TIMESTAMPED_ORDER_BOOK", "FRESH_AGGRESSOR_FLOW"],
});
t.check("missing timestamped book and fresh flow are explicitly degraded", missingBook.status === "DEGRADED"
  && missingBook.alarms.includes("MISSING_MICROSTRUCTURE") && missingBook.lastBookMs === null);
const staleBook = evaluateVenueHealth("BYBIT", 1_000_000, {
  lastBookMs: 1_000_000 - 45_000, missingFamilies: ["FRESH_AGGRESSOR_FLOW"],
});
t.check("stale order book and stale flow evidence cannot report healthy", staleBook.status === "DEGRADED"
  && staleBook.alarms.includes("STALE_ORDER_BOOK") && staleBook.alarms.includes("MISSING_MICROSTRUCTURE"));

t.check("monitor rejects crossed, empty and non-finite order books",
  isValidTopOfBook(100, 101) && !isValidTopOfBook(101, 100) && !isValidTopOfBook(0, 100) && !isValidTopOfBook(Number.NaN, 100));
let invalidSpreadRejected = false;
try { parseMonitorMaxSpreadPct("NaN"); } catch { invalidSpreadRejected = true; }
t.check("invalid spread threshold cannot disable monitor spread guard", invalidSpreadRejected);
t.check("valid monitor spread threshold is parsed", parseMonitorMaxSpreadPct("0.75") === 0.75);

t.check("monitor readiness accepts only recent healthy market snapshots",
  isVenueSnapshotReady({ status: "HEALTHY", atMs: 999_000 }, 1_000_000, 30_000)
  && !isVenueSnapshotReady({ status: "DEGRADED", atMs: 999_000 }, 1_000_000, 30_000)
  && !isVenueSnapshotReady({ status: "HEALTHY", atMs: 900_000 }, 1_000_000, 30_000)
  && !isVenueSnapshotReady(null, 1_000_000, 30_000));

const futureBook = evaluateVenueHealth("BINANCE", 1_000_000, {
  lastBookMs: 1_000_000 + 180_000,
});
t.check("future order-book timestamp is a clock-skew alarm", futureBook.status === "UNHEALTHY" && futureBook.alarms.includes("CLOCK_SKEW"));

// Timeframe policy
t.check("production allows H1 and H4", productionSignalTimeframes().join() === "1h,4h");
t.check("H1/H4 allowed in production", checkTimeframe("1h").allowed && checkTimeframe("4h").allowed);
t.check("M15 rejected in production", !checkTimeframe("15m").allowed);
t.check("M15 allowed in explicit research mode", checkTimeframe("15m", "RESEARCH", { allowM15Research: true }).allowed);
t.check("M15 blocked in research when allowM15Research=false", !checkTimeframe("15m", "RESEARCH", { allowM15Research: false }).allowed);
t.check("filterTimeframes strips M15 from production list", filterTimeframes(["15m", "1h", "4h"]).join() === "1h,4h");
t.check("baseline defaults satisfy production policy", !settingsViolateProductionTimeframePolicy(DEFAULT_SETTINGS));
t.check("settings with M15 production timeframe detected", settingsViolateProductionTimeframePolicy({ signalTimeframes: ["1h", "15m"] }));
t.done();
