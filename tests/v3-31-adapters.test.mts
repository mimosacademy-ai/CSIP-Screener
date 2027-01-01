/** V3.1 P0-A/B: real microstructure adapters + governed transport tests. No network. */
import "./env.mts";
import { suite, near } from "./v3-helpers.mts";
import { createBinanceV3Adapter, createBybitV3Adapter, BybitLiquidationStream, type V3Transport } from "../src/lib/providers/v3Exchange";
import { governedFetchJson, configureGovernor, resetGovernor, governorDiagnostics, governorMetrics, setGovernedHook } from "../src/lib/providers/v3Governor";
import { fetchJson, resetLimits } from "../src/lib/providers/http";
import { RateLimitedError } from "../src/lib/providers/http";
import { classifyFailure } from "../src/lib/v3/rateGovernance";

const t = suite("V3.1 exchange adapters and governor");
const NOW = 1_800_000_000_000;

type MockCall = { host: string; path: string; query: Record<string, string | number | undefined>; exchange: string; endpoint: string };
function mockTransport(handler: (c: MockCall) => unknown, now = () => NOW): { fn: V3Transport; calls: MockCall[] } {
  const calls: MockCall[] = [];
  const fn: V3Transport = async (opts) => {
    calls.push({ host: opts.host, path: opts.path, query: opts.query ?? {}, exchange: opts.exchange, endpoint: opts.endpoint });
    return handler(opts as MockCall);
  };
  return { fn, calls };
}

const binanceBook = {
  E: NOW - 1000,
  bids: [["50000", "2"], ["49990", "3"]],
  asks: [["50010", "1.5"], ["50020", "2"]],
};
const bybitBook = {
  retCode: 0, retMsg: "OK",
  result: { b: [["50000", "2"], ["49990", "3"]], a: [["50010", "1.5"], ["50020", "2"]], ts: NOW - 1000, u: 1 },
};

// 1. Valid Binance microstructure
{
  const { fn, calls } = mockTransport((c) => {
    if (c.path === "/futures/data/openInterestHist") return [{ symbol: "BTCUSDT", timestamp: NOW - 3_600_000, sumOpenInterest: "1000" }, { symbol: "BTCUSDT", timestamp: NOW - 1000, sumOpenInterest: "1100" }, { symbol: "ETHUSDT", timestamp: NOW - 1000, sumOpenInterest: "1" }];
    if (c.path.endsWith("aggTrades")) return [{ a: 1, p: "50000", q: "3", T: NOW - 2000, m: false }, { a: 2, p: "50000", q: "1", T: NOW - 1000, m: true }];
    if (c.path.endsWith("depth")) return binanceBook;
    // There is no public REST liquidation history fallback.
    throw new Error(`unexpected path ${c.path}`);
  });
  const socket: import("../src/lib/providers/v3Exchange").V3SocketLike = { send: () => {}, close: () => {}, onopen: null, onmessage: null, onclose: null, onerror: null };
  const a = createBinanceV3Adapter({ transport: fn, now: () => NOW, socketFactory: () => socket });
  const oi = await a.getOpenInterestHistory({ symbol: "BTCUSDT" });
  t.check("Binance OI rows parsed with timestamps", oi.length === 2 && oi[1].value === 1100);
  const flow = await a.getAggressorFlow({ symbol: "BTCUSDT" });
  t.check("Binance aggressor sides from m flag (no fabricated CVD)", flow.length === 2 && flow[0].takerBuyVolume === 3 && flow[1].takerSellVolume === 1);
  const book = await a.getOrderBook({ symbol: "BTCUSDT" });
  t.check("Binance multi-level book with provenance", book.bids.length === 2 && book.asks.length === 2 && book.meta.source === "BINANCE:fapi/v1/depth" && !book.meta.stale);
  await a.getLiquidations({ symbol: "BTCUSDT" });
  socket.onopen?.();
  socket.onmessage?.({ data: JSON.stringify({ e: "forceOrder", o: { s: "BTCUSDT", S: "SELL", X: "FILLED", z: "2", ap: "50000", T: NOW - 1000 } }) });
  const liq = await a.getLiquidations({ symbol: "BTCUSDT" });
  t.check("Binance long force order maps to long liquidation usd", liq?.length === 1 && near(liq[0].longLiquidationUsd, 100_000));
  a.liquidationStream.stop();
  const pin = a.venuePin("BTCUSDT", NOW);
  t.check("Binance venue pin has exact source strings", pin.exchange === "BINANCE" && pin.instrumentId === "BTCUSDT-PERP" && pin.priceSource === "BINANCE:fapi/v1/klines");
  t.check("shared cache avoids duplicate calls; liquidations make no REST request", calls.length === 3 && (await a.getOpenInterestHistory({ symbol: "BTCUSDT" })).length === 2 && calls.length === 3);
}

// 2. Valid Bybit microstructure
{
  const { fn, calls } = mockTransport((c) => {
    if (c.path.endsWith("open-interest") && c.query.intervalTime === "1h") return { retCode: 0, retMsg: "OK", result: { category: "linear", symbol: "BTCUSDT", list: [{ openInterest: "1000000", timestamp: String(NOW - 1000) }] } };
    if (c.path.endsWith("recent-trade")) return { retCode: 0, retMsg: "OK", result: { category: "linear", list: [{ symbol: "BTCUSDT", execId: "1", side: "Buy", size: "2", time: String(NOW - 2000) }, { symbol: "BTCUSDT", execId: "2", side: "Sell", size: "1", time: String(NOW - 1000) }] } };
    if (c.path.endsWith("orderbook")) return bybitBook;
    if (c.path.endsWith("kline")) return { retCode: 0, retMsg: "OK", result: { list: [["1700000000000", "49900", "50100", "49800", "50050", "10"]] } };
    throw new Error(`unexpected path ${c.path}`);
  });
  const a = createBybitV3Adapter({ transport: fn, now: () => NOW,
    socketFactory: () => ({ send: () => {}, close: () => {}, onopen: null, onmessage: null, onclose: null, onerror: null }) });
  t.check("Bybit native OI quantity", (await a.getOpenInterestHistory({ symbol: "BTCUSDT" }))[0].value === 1_000_000);
  t.check("Bybit aggressor flow", (await a.getAggressorFlow({ symbol: "BTCUSDT" })).some((r) => r.takerBuyVolume === 2));
  t.check("Bybit orderbook with source", (await a.getOrderBook({ symbol: "BTCUSDT" })).meta.source === "BYBIT:/v5/market/orderbook");
  const spot = await a.getSpotReference("BTCUSDT");
  t.check("Bybit spot reference is explicitly SPOT", spot.marketType === "SPOT" && spot.price === 50050);
  t.check("Bybit liquidations not fabricated before WS observations", (await a.getLiquidations({ symbol: "BTCUSDT" })) === null);
  a.liquidationStream.stop();
  t.check("Bybit call count", calls.length === 4);
}

// 3. Empty / malformed / stale / skew / missing endpoint
{
  const { fn } = mockTransport(() => ({ bids: [], asks: [] }));
  const a = createBinanceV3Adapter({ transport: fn, now: () => NOW });
  let crossed = false;
  try { await a.getOrderBook({ symbol: "BTCUSDT" }); } catch { crossed = true; }
  t.check("empty orderbook is rejected, not fabricated", crossed);
}
{
  const { fn } = mockTransport(() => ({ E: NOW - 1000, bids: [["abc", "1"]], asks: [["50010", "1"]] }));
  const a = createBinanceV3Adapter({ transport: fn, now: () => NOW });
  let bad = false;
  try { await a.getOrderBook({ symbol: "BTCUSDT" }); } catch { bad = true; }
  t.check("malformed price is rejected", bad);
}
{
  const { fn } = mockTransport(() => ({ E: NOW - 120_000, bids: [["50000", "2"]], asks: [["50010", "2"]] }));
  const a = createBinanceV3Adapter({ transport: fn, now: () => NOW, ttlMs: 0 });
  const book = await a.getOrderBook({ symbol: "BTCUSDT" });
  t.check("stale observation flagged in meta", book.meta.stale === true && book.meta.maxAgeMs === 30_000);
}
{
  const { fn } = mockTransport(() => ({ E: NOW + 500_000, bids: [["50000", "2"]], asks: [["50010", "2"]] }));
  const a = createBinanceV3Adapter({ transport: fn, now: () => NOW });
  let skew = false;
  try { await a.getOrderBook({ symbol: "BTCUSDT" }); } catch (e) { skew = /skew/i.test((e as Error).message); }
  t.check("future timestamp skew rejected", skew);
}
{
  const { fn } = mockTransport(() => { const e = new Error("404 Not Found") as Error & { status?: number }; e.status = 404; throw e; });
  const a = createBybitV3Adapter({ transport: fn, now: () => NOW });
  let missing = false;
  try { await a.getOpenInterestHistory({ symbol: "BTCUSDT" }); } catch (e) { missing = (e as { status?: number }).status === 404; }
  t.check("missing endpoint surfaces error without synthetic data", missing);
}

// 4. WebSocket liquidation disconnect/reconnect/malformed frame
{
  const sockets: Array<{
    url: string; onopen: (() => void) | null; onmessage: ((e: { data: string }) => void) | null;
    onclose: ((e: unknown) => void) | null; send: (s: string) => void; close: () => void;
  }> = [];
  const stream = new BybitLiquidationStream({
    now: () => NOW,
    socketFactory: (url) => {
      const s = { url, onopen: null, onmessage: null, onerror: null, onclose: null, send: () => {}, close: () => {} };
      sockets.push(s);
      return s;
    },
  });
  stream.start("BTCUSDT");
  sockets[0].onopen?.();
  sockets[0].onmessage?.({ data: JSON.stringify({ topic: "allLiquidation.BTCUSDT", data: [{ s: "BTCUSDT", S: "Buy", v: "2", p: "50000", T: NOW - 1000 }] }) });
  t.check("WS liquidation uses position side and converts base size to USD", stream.snapshot()?.[0].longLiquidationUsd === 100_000);
  sockets[0].onmessage?.({ data: "not-json" });
  t.check("malformed WS frame ignored", stream.snapshot()?.length === 1);
  sockets[0].onclose?.({});
  t.check("disconnect reports unavailable, never synthetic", stream.snapshot() === null && stream.state.attempts === 1);
  stream.stop();
}

// 5. Governed transport: real fetchJson calls pass through RequestGovernor with single retry owner
{
  resetGovernor(); resetLimits();
  configureGovernor({ venueWeightPerMinute: 1000, maxInFlight: 3, circuitFailureThreshold: 10, base429CooldownMs: 60_000, base418CooldownMs: 300_000 });
  setGovernedHook(governedFetchJson);
  const realFetch = globalThis.fetch;
  let hits = 0;
  globalThis.fetch = (async () => {
    hits++;
    return new Response(JSON.stringify([{ symbol: "BTCUSDT", timestamp: Date.now() - 1000, sumOpenInterest: "42" }]), { status: 200, headers: { "x-mbx-used-weight-1m": "2" } });
  }) as never;
  const a = createBinanceV3Adapter(); // default governed transport
  const oi = await a.getOpenInterestHistory({ symbol: "BTCUSDT" });
  const diag = governorDiagnostics();
  t.check("real adapter request passes through governor", oi.length === 1 && hits === 1 && diag.metrics.requests >= 1 && diag.exchanges.BINANCE.successes === 1);
  t.check("endpoint budget and status recorded", diag.metrics.byEndpoint.openInterestHist !== undefined && diag.metrics.byStatus["200"] >= 1);
  t.check("health score present", diag.exchanges.BINANCE.healthScore === 1);

  // 429 cooldown blocks next request without sending it
  globalThis.fetch = (async () => new Response("{}", { status: 429, headers: { "retry-after": "60" } })) as never;
  let throttled = false;
  try { await fetchJson({ host: "https://fapi.binance.com", path: "/fapi/v1/depth", query: { symbol: "BTCUSDT" } }); }
  catch (e) { throttled = e instanceof RateLimitedError; }
  const before = hits;
  let blocked = false;
  try { await fetchJson({ host: "https://fapi.binance.com", path: "/fapi/v1/depth", query: { symbol: "BTCUSDT" } }); }
  catch (e) { blocked = e instanceof RateLimitedError; }
  t.check("429 opens cooldown and blocks subsequent governed request", throttled && blocked && hits === before && governorMetrics().blocked >= 1);

  // 418 ban classification and circuit opening
  resetGovernor();
  configureGovernor({ base418CooldownMs: 300_000 });
  globalThis.fetch = (async () => { hits++; return new Response("IP banned until tomorrow", { status: 418 }); }) as never;
  const hitsAtBan = hits;
  for (let i = 0; i < 3; i++) {
    await fetchJson({ host: "https://api.bybit.com", path: "/v5/market/orderbook", query: { category: "linear" } }).catch(() => null);
  }
  const bybitState = governorDiagnostics().exchanges.BYBIT;
  t.check("418 is classified as IP ban and opens circuit", classifyFailure(418) === "IP_BAN_418" && bybitState.circuit === "OPEN" && bybitState.bans >= 1 && hits === hitsAtBan + 1, [bybitState, hits, hitsAtBan]);

  globalThis.fetch = realFetch;
  setGovernedHook(null);
  resetGovernor(); resetLimits();
}

t.done();
