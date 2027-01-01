/**
 * Real public exchange V3 microstructure adapters (V3.1 P0-A).
 *
 * Covers Binance USD-M Futures and Bybit V5 linear perpetuals. All requests
 * route through the governed transport (`governedFetchJson`), never use
 * authenticated trading endpoints, and carry explicit provenance, timestamps,
 * staleness and gap/skew validation. Missing feeds return null/empty rather
 * than fabricated values.
 */
import { levels, readBook } from "./flow";
import { governedFetchJson, type GovernedFetchOptions } from "./v3Governor";
import { BoundedCache } from "@/lib/v3/scannerPerformance";
import { pinVenue } from "@/lib/v3/venue";
import { finite, type ExchangeId, type MarketType, type VenuePin } from "@/lib/v3/types";
import type { BookLevel } from "@/lib/v3/executionV3";
import type { TimestampedValue } from "@/lib/v3/types";
import type { LiquidationRow } from "@/lib/v3/microstructure";
import type { MarketProvider } from "./types";

export type V3Transport = <T>(opts: GovernedFetchOptions) => Promise<T>;

export type V3AdapterConfig = {
  transport?: V3Transport;
  host?: string;
  spotHost?: string;
  wsUrl?: string;
  ttlMs?: number;
  cacheMaxEntries?: number;
  now?: () => number;
  /** Optional WebSocket factory for liquidation streams (tests inject a fake). */
  socketFactory?: (url: string) => V3SocketLike;
};

export type V3SocketLike = {
  send(data: string): void;
  close(): void;
  onopen: (() => void) | null;
  onmessage: ((event: { data: string }) => void) | null;
  onerror: ((event: unknown) => void) | null;
  onclose: ((event: unknown) => void) | null;
};

export type V3ObservationMeta = {
  exchange: ExchangeId;
  instrumentId: string;
  marketType: MarketType;
  source: string;
  receivedAtMs: number;
  observationMs: number | null;
  stale: boolean;
  maxAgeMs: number;
};

export type OpenInterestResult = { rows: TimestampedValue[]; unit: "CONTRACTS" | "USD"; meta: V3ObservationMeta };
export type AggressorFlowResult = {
  rows: Array<{ timestampMs: number; takerBuyVolume: number; takerSellVolume: number; exchange: ExchangeId; instrumentId: string }>;
  meta: V3ObservationMeta;
};
export type OrderBookResult = {
  bids: BookLevel[]; asks: BookLevel[]; observationMs: number | null;
  meta: V3ObservationMeta;
};
export type SpotReferenceResult = {
  price: number; observationMs: number | null; marketType: "SPOT"; meta: V3ObservationMeta;
};
export type LiquidationResult = { rows: LiquidationRow[]; meta: V3ObservationMeta };

const DEFAULT_TTL_MS = 30_000;
const TTL_BY_FEATURE: Record<string, number> = {
  oi: 60_000, flow: 15_000, book: 5_000, spot: 15_000, liq: 15_000,
};

function makeCache(config: V3AdapterConfig) {
  return new BoundedCache<string, unknown>({
    ttlMs: config.ttlMs ?? DEFAULT_TTL_MS,
    maxEntries: config.cacheMaxEntries ?? 256,
    now: config.now ?? Date.now,
  });
}

function meta(args: {
  exchange: ExchangeId; instrumentId: string; source: string;
  observationMs: number | null; receivedAtMs: number; maxAgeMs: number;
}): V3ObservationMeta {
  return {
    exchange: args.exchange, instrumentId: args.instrumentId, marketType: "PERPETUAL",
    source: args.source, receivedAtMs: args.receivedAtMs, observationMs: args.observationMs,
    stale: args.observationMs !== null && args.receivedAtMs - args.observationMs > args.maxAgeMs,
    maxAgeMs: args.maxAgeMs,
  };
}

/** Group aggressor trade rows into 1-second buckets to bound memory. */
function bucketFlow(
  rows: Array<{ timestampMs: number; buy: number; sell: number }>,
  exchange: ExchangeId,
  instrumentId: string,
) {
  const bySecond = new Map<number, { takerBuyVolume: number; takerSellVolume: number }>();
  for (const r of rows) {
    const ts = Math.floor(r.timestampMs / 1000) * 1000;
    const cur = bySecond.get(ts) ?? { takerBuyVolume: 0, takerSellVolume: 0 };
    cur.takerBuyVolume += r.buy;
    cur.takerSellVolume += r.sell;
    bySecond.set(ts, cur);
  }
  return [...bySecond].sort((a, b) => a[0] - b[0]).map(([timestampMs, v]) => ({
    timestampMs, ...v, exchange, instrumentId,
  }));
}

function checkSkew(observationMs: number | null, receivedAtMs: number, maxSkewMs = 120_000): void {
  if (observationMs !== null && observationMs > receivedAtMs + maxSkewMs) {
    throw new Error(`Exchange timestamp skew: observation ${observationMs} is ahead of receive time by ${observationMs - receivedAtMs}ms`);
  }
}

/* -------------------------------------------------------------------------- *
 * BINANCE USD-M FUTURES
 * -------------------------------------------------------------------------- */

export const BINANCE_FAPI = process.env.BINANCE_FAPI_HOST ?? "https://fapi.binance.com";
export const BINANCE_SPOT_API = process.env.BINANCE_SPOT_HOST ?? "https://api.binance.com";
const BINANCE_OI_PERIOD: Record<string, string> = { "5m": "5m", "15m": "15m", "1h": "1h", "4h": "4h", "1d": "1d" };

export function createBinanceV3Adapter(config: V3AdapterConfig = {}) {
  const transport: V3Transport = config.transport ?? governedFetchJson;
  const cache = makeCache(config);
  const host = config.host ?? BINANCE_FAPI;
  const spotHost = config.spotHost ?? BINANCE_SPOT_API;
  const now = config.now ?? Date.now;
  const EX: ExchangeId = "BINANCE";
  const call = <T>(path: string, query: Record<string, string | number | undefined>, endpoint: string, opts: { spot?: boolean } = {}) =>
    transport<T>({
      host: opts.spot ? spotHost : host,
      limitGroup: opts.spot ? "BINANCE_SPOT" : "Binance futures",
      path, query, exchange: EX, endpoint, weight: 2, rateLimitPerSecond: 6,
      timeoutMs: 12_000, maxAttempts: 3,
    });

  /** Binance USD-M historical OI: /futures/data/openInterestHist (weight 1). */
  async function getOpenInterestHistory(args: { symbol: string; limit?: number }): Promise<TimestampedValue[]> {
    const limit = Math.max(1, Math.min(500, Math.floor(args.limit ?? 100)));
    const key = `oi:${args.symbol}:${limit}`;
    const hit = cache.get(key) as OpenInterestResult | undefined;
    if (hit) return hit.rows;
    const rows = await call<Array<{ symbol: string; timestamp: number; sumOpenInterest: string }>>(
      "/futures/data/openInterestHist",
      { symbol: args.symbol, period: BINANCE_OI_PERIOD["1h"], limit },
      "openInterestHist",
    );
    const received = now();
    const parsed = (Array.isArray(rows) ? rows : [])
      .filter((r) => r.symbol === args.symbol)
      .map((r) => ({ value: Number(r.sumOpenInterest), timestampMs: Number(r.timestamp) }))
      .filter((r) => finite(r.value) && r.value > 0 && finite(r.timestampMs))
      .sort((a, b) => a.timestampMs - b.timestampMs);
    if (parsed.length) checkSkew(parsed.at(-1)!.timestampMs, received);
    cache.set(key, {
      rows: parsed,
      unit: "CONTRACTS",
      meta: meta({ exchange: EX, instrumentId: args.symbol, source: "BINANCE:fapi/v1/openInterestHist", observationMs: parsed.at(-1)?.timestampMs ?? null, receivedAtMs: received, maxAgeMs: 15 * 60_000 }),
    } satisfies OpenInterestResult, TTL_BY_FEATURE.oi);
    return parsed;
  }

  /** Binance USD-M native aggressor sides from /fapi/v1/aggTrades (weight 4). */
  async function getAggressorFlow(args: { symbol: string; limit?: number }) {
    const limit = Math.max(1, Math.min(1000, Math.floor(args.limit ?? 500)));
    const key = `flow:${args.symbol}:${limit}`;
    const hit = cache.get(key) as AggressorFlowResult | undefined;
    if (hit) return hit.rows;
    const raw = await call<Array<{ a: number; p: string; q: string; T: number; m: boolean }>>(
      "/fapi/v1/aggTrades", { symbol: args.symbol, limit }, "aggTrades",
    );
    const received = now();
    const list = Array.isArray(raw) ? raw : [];
    const rows = bucketFlow(list.flatMap((t) => {
      const qty = Number(t.q), timestampMs = Number(t.T);
      if (!finite(qty) || qty <= 0 || !finite(timestampMs)) return [];
      // m = buyer is maker: true -> seller is aggressor (taker sell); false -> buyer is taker.
      return [{ timestampMs, buy: t.m === false ? qty : 0, sell: t.m === true ? qty : 0 }];
    }), EX, args.symbol);
    if (rows.length) checkSkew(rows.at(-1)!.timestampMs, received);
    cache.set(key, {
      rows,
      meta: meta({ exchange: EX, instrumentId: args.symbol, source: "BINANCE:fapi/v1/aggTrades", observationMs: rows.at(-1)?.timestampMs ?? null, receivedAtMs: received, maxAgeMs: 60_000 }),
    } satisfies AggressorFlowResult, TTL_BY_FEATURE.flow);
    return rows;
  }

  /** Multi-level futures order book: /fapi/v1/depth (weight depends on limit). */
  async function getOrderBook(args: { symbol: string; depth?: number }): Promise<OrderBookResult> {
    const depth = Math.max(5, Math.min(1000, Math.floor(args.depth ?? 100)));
    const key = `book:${args.symbol}:${depth}`;
    const hit = cache.get(key) as OrderBookResult | undefined;
    if (hit) return hit;
    const raw = await call<{ lastUpdateId?: number; E?: number; bids: Array<[string, string]>; asks: Array<[string, string]> }>(
      "/fapi/v1/depth", { symbol: args.symbol, limit: depth }, "depth",
    );
    const received = now();
    const bids = levels(raw?.bids).map(([price, size]): BookLevel => ({ price, size }));
    const asks = levels(raw?.asks).map(([price, size]): BookLevel => ({ price, size }));
    const observationMs = finite(raw?.E) ? raw!.E! : null;
    checkSkew(observationMs, received);
    const book = readBook(levels(raw?.bids), levels(raw?.asks));
    if (book.bid === null || book.ask === null || book.ask < book.bid) {
      throw new Error(`Binance order book for ${args.symbol} is crossed or one-sided`);
    }
    return {
      bids, asks, observationMs,
      meta: meta({ exchange: EX, instrumentId: args.symbol, source: "BINANCE:fapi/v1/depth", observationMs, receivedAtMs: received, maxAgeMs: 30_000 }),
    };
  }

  /** Explicit SPOT reference price from Binance spot API; never a futures price relabelled as spot. */
  async function getSpotReference(symbol: string): Promise<SpotReferenceResult> {
    const spotSymbol = symbol.replace(/USDT$/, "") + "USDT";
    const key = `spot:${spotSymbol}`;
    const hit = cache.get(key) as SpotReferenceResult | undefined;
    if (hit) return hit;
    const raw = await call<{ lastPrice: string; closeTime: number }>(
      "/api/v3/ticker/24hr", { symbol: spotSymbol }, "spotTicker24hr", { spot: true },
    );
    const received = now();
    const price = Number(raw?.lastPrice);
    const observationMs = finite(raw?.closeTime) ? raw.closeTime : null;
    if (!finite(price) || price <= 0) throw new Error(`Invalid Binance spot price for ${spotSymbol}`);
    checkSkew(observationMs, received);
    return {
      price, observationMs, marketType: "SPOT",
      meta: { ...meta({ exchange: EX, instrumentId: spotSymbol, source: "BINANCE:api/v3/ticker/24hr", observationMs, receivedAtMs: received, maxAgeMs: 60_000 }), marketType: "SPOT" },
    };
  }

  /** Native liquidation force orders: /fapi/v1/allForceOrders (weight 40). */
  async function getLiquidations(args: { symbol: string; limit?: number }) {
    const limit = Math.max(1, Math.min(100, Math.floor(args.limit ?? 100)));
    const key = `liq:${args.symbol}:${limit}`;
    const hit = cache.get(key) as LiquidationResult | undefined;
    if (hit) return hit.rows;
    const raw = await call<Array<{ side: string; origQty: string; averagePrice: string; time: number; status: string }>>(
      "/fapi/v1/allForceOrders", { symbol: args.symbol, limit }, "allForceOrders",
    );
    const received = now();
    // A liquidated LONG is closed by a SELL force order; a liquidated SHORT by BUY.
    const rows: LiquidationRow[] = (Array.isArray(raw) ? raw : [])
      .filter((r) => r.status === "FILLED" && (r.side === "SELL" || r.side === "BUY"))
      .map((r) => {
        const qty = Number(r.origQty), px = Number(r.averagePrice), timestampMs = Number(r.time);
        return {
          timestampMs, price: px,
          longLiquidationUsd: r.side === "SELL" && finite(qty) && finite(px) && px > 0 ? qty * px : 0,
          shortLiquidationUsd: r.side === "BUY" && finite(qty) && finite(px) && px > 0 ? qty * px : 0,
        };
      })
      .filter((r) => finite(r.timestampMs) && r.longLiquidationUsd + r.shortLiquidationUsd > 0)
      .sort((a, b) => a.timestampMs - b.timestampMs);
    if (rows.length) checkSkew(rows.at(-1)!.timestampMs, received);
    cache.set(key, {
      rows,
      meta: meta({ exchange: EX, instrumentId: args.symbol, source: "BINANCE:fapi/v1/allForceOrders", observationMs: rows.at(-1)?.timestampMs ?? null, receivedAtMs: received, maxAgeMs: 60_000 }),
    } satisfies LiquidationResult, TTL_BY_FEATURE.liq);
    return rows;
  }

  return {
    venuePin: (symbol: string, signalCreatedAtMs: number): VenuePin => pinVenue({
      exchange: EX, symbol, instrumentId: `${symbol}-PERP`, marketType: "PERPETUAL",
      quoteCurrency: "USDT", baseCurrency: symbol.replace(/USDT$/, ""),
      priceSource: "BINANCE:fapi/v1/klines",
      fundingSource: "BINANCE:fapi/v1/premiumIndex",
      basisSource: "BINANCE:api/v3/ticker/24hr + fapi/v1/premiumIndex",
      orderBookSource: "BINANCE:fapi/v1/depth",
      signalCreatedAtMs,
    }),
    fundingIntervalMs: 8 * 3_600_000,
    getOpenInterestHistory,
    getAggressorFlow,
    getOrderBook,
    getSpotReference,
    getLiquidations,
    invalidate: () => cache.clear(),
    meta: { cacheStats: () => cache.stats },
  };
}

/* -------------------------------------------------------------------------- *
 * BYBIT V5 LINEAR PERPETUALS
 * -------------------------------------------------------------------------- */

export const BYBIT_API = process.env.BYBIT_API_HOST ?? "https://api.bybit.com";
export const BYBIT_WS = process.env.BYBIT_WS_URL ?? "wss://stream.bybit.com/v5/public/linear";
const BYBIT_OI_INTERVAL: Record<string, string> = { "5m": "5", "15m": "15", "1h": "60", "4h": "240", "1d": "D" };

/**
 * Bounded public WebSocket liquidation buffer with reconnect/backoff and
 * gap detection. Never fabricates data when the stream is disconnected.
 */
export class BybitLiquidationStream {
  private buffer: LiquidationRow[] = [];
  private socket: V3SocketLike | null = null;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private attempts = 0;
  private closed = false;
  private connectedAtMs: number | null = null;
  private lastMessageMs: number | null = null;
  private readonly url: string;
  private readonly socketFactory: (url: string) => V3SocketLike;
  private readonly now: () => number;

  constructor(opts: { url?: string; socketFactory?: (url: string) => V3SocketLike; now?: () => number } = {}) {
    this.url = opts.url ?? BYBIT_WS;
    this.socketFactory = opts.socketFactory ?? ((url: string) => new WebSocket(url) as unknown as V3SocketLike);
    this.now = opts.now ?? Date.now;
  }

  get state() {
    return {
      connected: this.connectedAtMs !== null,
      attempts: this.attempts,
      bufferedRows: this.buffer.length,
      connectedAtMs: this.connectedAtMs,
      lastMessageMs: this.lastMessageMs,
    };
  }

  start(symbol: string): void {
    if (this.socket || this.reconnectTimer) return;
    this.closed = false;
    this.buffer = [];
    this.lastMessageMs = null;
    const socket = this.socketFactory(this.url);
    this.socket = socket;
    socket.onopen = () => {
      this.attempts = 0;
      this.connectedAtMs = this.now();
      socket.send(JSON.stringify({ op: "subscribe", args: [`allLiquidation.${symbol}`] }));
    };
    socket.onmessage = (event) => {
      try {
        const msg = JSON.parse(String(event.data)) as {
          topic?: string; data?: Array<{ s?: string; S?: string; v?: string; p?: string; T?: number }>;
        };
        if (msg.topic !== `allLiquidation.${symbol}` || !Array.isArray(msg.data)) return;
        const received = this.now();
        for (const d of msg.data) {
          const qty = Number(d.v), px = Number(d.p), ts = Number(d.T);
          const usd = qty * px;
          if (d.s !== symbol || (d.S !== "Buy" && d.S !== "Sell") || !(qty > 0 && px > 0 && finite(usd))
            || !finite(ts) || ts <= 0 || ts > received) continue;
          this.lastMessageMs = received;
          // Bybit S is the liquidated position side, not the closing order side.
          this.buffer.push({ timestampMs: ts, price: px, longLiquidationUsd: d.S === "Buy" ? usd : 0, shortLiquidationUsd: d.S === "Sell" ? usd : 0 });
        }
        // Bounded ring buffer; drop oldest observations.
        if (this.buffer.length > 500) this.buffer = this.buffer.slice(-500);
      } catch {
        // Malformed frame is ignored, never converted into synthetic liquidations.
      }
    };
    socket.onerror = () => { /* close event drives reconnect */ };
    socket.onclose = () => {
      if (this.socket !== socket) return;
      this.socket = null;
      this.connectedAtMs = null;
      if (this.closed) return;
      this.attempts++;
      const backoff = Math.min(60_000, 1000 * 2 ** Math.min(this.attempts, 6)) * (0.8 + Math.random() * 0.4);
      this.reconnectTimer = setTimeout(() => { this.reconnectTimer = null; if (!this.closed) this.start(symbol); }, backoff);
      this.reconnectTimer.unref?.();
    };
  }

  snapshot(maxAgeMs = 60_000): LiquidationRow[] | null {
    if (this.connectedAtMs === null || this.buffer.length === 0) return null;
    const cutoff = this.now() - maxAgeMs;
    const fresh = this.buffer.filter((r) => r.timestampMs >= cutoff);
    if (fresh.length < this.buffer.length && this.lastMessageMs !== null && this.now() - this.lastMessageMs > maxAgeMs) return null;
    return fresh.length ? fresh : null;
  }

  stop(): void {
    this.closed = true;
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
    this.reconnectTimer = null;
    if (this.socket) {
      const socket = this.socket;
      socket.onopen = socket.onmessage = socket.onclose = socket.onerror = null;
      socket.close();
    }
    this.socket = null;
    this.connectedAtMs = null;
  }
}

export function createBybitV3Adapter(config: V3AdapterConfig = {}) {
  const transport: V3Transport = config.transport ?? governedFetchJson;
  const cache = makeCache(config);
  const host = config.host ?? BYBIT_API;
  const now = config.now ?? Date.now;
  const EX: ExchangeId = "BYBIT";
  const streams = new Map<string, BybitLiquidationStream>();

  const call = <T>(path: string, query: Record<string, string | number | undefined>, endpoint: string, opts: { weight?: number } = {}) =>
    transport<T>({ host, limitGroup: "BYBIT", path, query, exchange: EX, endpoint, weight: opts.weight ?? 2, rateLimitPerSecond: 8, timeoutMs: 12_000, maxAttempts: 3 });

  async function getOpenInterestHistory(args: { symbol: string; limit?: number }) {
    const limit = Math.max(1, Math.min(200, Math.floor(args.limit ?? 100)));
    const key = `oi:${args.symbol}:${limit}`;
    const hit = cache.get(key) as OpenInterestResult | undefined;
    if (hit) return hit.rows;
    const res = await call<{ retCode: number; retMsg: string; result: { list: Array<{ openInterestValue: string; timestamp: string }> } }>(
      "/v5/market/open-interest", { category: "linear", symbol: args.symbol, intervalTime: BYBIT_OI_INTERVAL["1h"], limit }, "openInterest",
    );
    if (res.retCode !== 0) throw new Error(`Bybit open-interest error: ${res.retMsg}`);
    const received = now();
    const rows = (res.result?.list ?? [])
      .map((r) => ({ value: Number(r.openInterestValue), timestampMs: Number(r.timestamp) }))
      .filter((r) => finite(r.value) && r.value > 0 && finite(r.timestampMs))
      .sort((a, b) => a.timestampMs - b.timestampMs);
    if (rows.length) checkSkew(rows.at(-1)!.timestampMs, received);
    cache.set(key, {
      rows, unit: "USD",
      meta: meta({ exchange: EX, instrumentId: args.symbol, source: "BYBIT:/v5/market/open-interest", observationMs: rows.at(-1)?.timestampMs ?? null, receivedAtMs: received, maxAgeMs: 15 * 60_000 }),
    } satisfies OpenInterestResult, TTL_BY_FEATURE.oi);
    return rows;
  }

  async function getAggressorFlow(args: { symbol: string; limit?: number }) {
    const limit = Math.max(1, Math.min(1000, Math.floor(args.limit ?? 500)));
    const key = `flow:${args.symbol}:${limit}`;
    const hit = cache.get(key) as AggressorFlowResult | undefined;
    if (hit) return hit.rows;
    const res = await call<{ retCode: number; retMsg: string; result: { list: Array<{ side: string; size: string; timestamp: string }> } }>(
      "/v5/market/recent-trade", { category: "linear", symbol: args.symbol, limit }, "recentTrade",
    );
    if (res.retCode !== 0) throw new Error(`Bybit recent-trade error: ${res.retMsg}`);
    const received = now();
    const rows = bucketFlow((res.result?.list ?? []).flatMap((t) => {
      const size = Number(t.size), timestampMs = Number(t.timestamp);
      if (!finite(size) || size <= 0 || !finite(timestampMs) || (t.side !== "Buy" && t.side !== "Sell")) return [];
      return [{ timestampMs, buy: t.side === "Buy" ? size : 0, sell: t.side === "Sell" ? size : 0 }];
    }), EX, args.symbol);
    if (rows.length) checkSkew(rows.at(-1)!.timestampMs, received);
    cache.set(key, {
      rows,
      meta: meta({ exchange: EX, instrumentId: args.symbol, source: "BYBIT:/v5/market/recent-trade", observationMs: rows.at(-1)?.timestampMs ?? null, receivedAtMs: received, maxAgeMs: 60_000 }),
    } satisfies AggressorFlowResult, TTL_BY_FEATURE.flow);
    return rows;
  }

  async function getOrderBook(args: { symbol: string; depth?: number }): Promise<OrderBookResult> {
    const depth = Math.max(1, Math.min(500, Math.floor(args.depth ?? 200)));
    const key = `book:${args.symbol}:${depth}`;
    const hit = cache.get(key) as OrderBookResult | undefined;
    if (hit) return hit;
    const res = await call<{ retCode: number; retMsg: string; result: { b: Array<[string, string]>; a: Array<[string, string]>; ts: number; u: number } }>(
      "/v5/market/orderbook", { category: "linear", symbol: args.symbol, limit: depth }, "orderbook", { weight: depth > 50 ? 5 : 2 },
    );
    if (res.retCode !== 0) throw new Error(`Bybit orderbook error: ${res.retMsg}`);
    const received = now();
    const bids = levels(res.result?.b).map(([price, size]): BookLevel => ({ price, size }));
    const asks = levels(res.result?.a).map(([price, size]): BookLevel => ({ price, size }));
    const observationMs = finite(res.result?.ts) ? res.result.ts : null;
    checkSkew(observationMs, received);
    const book = readBook(levels(res.result?.b), levels(res.result?.a));
    if (book.bid === null || book.ask === null || book.ask < book.bid) {
      throw new Error(`Bybit order book for ${args.symbol} is crossed or one-sided`);
    }
    return {
      bids, asks, observationMs,
      meta: meta({ exchange: EX, instrumentId: args.symbol, source: "BYBIT:/v5/market/orderbook", observationMs, receivedAtMs: received, maxAgeMs: 30_000 }),
    };
  }

  async function getSpotReference(symbol: string): Promise<SpotReferenceResult> {
    const spotSymbol = symbol.replace(/USDT$/, "") + "USDT";
    const key = `spot:${spotSymbol}`;
    const hit = cache.get(key) as SpotReferenceResult | undefined;
    if (hit) return hit;
    // Spot 1m kline supplies an explicit exchange timestamp for skew checks.
    const res = await call<{ retCode: number; retMsg: string; result: { list: string[][] } }>(
      "/v5/market/kline", { category: "spot", symbol: spotSymbol, interval: "1", limit: 1 }, "spotKline",
    );
    if (res.retCode !== 0) throw new Error(`Bybit spot kline error: ${res.retMsg}`);
    const row = res.result?.list?.[0];
    const received = now();
    const price = Number(row?.[4]);
    const observationMs = Number(row?.[0]) + 60_000 - 1;
    if (!finite(price) || price <= 0 || !finite(observationMs)) throw new Error(`Invalid Bybit spot price for ${spotSymbol}`);
    checkSkew(observationMs, received);
    return {
      price, observationMs, marketType: "SPOT",
      meta: { ...meta({ exchange: EX, instrumentId: spotSymbol, source: "BYBIT:/v5/market/kline(category=spot)", observationMs, receivedAtMs: received, maxAgeMs: 120_000 }), marketType: "SPOT" },
    };
  }

  /** Bybit has no REST liquidation history; public allLiquidation WebSocket only. */
  async function getLiquidations(args: { symbol: string }): Promise<LiquidationRow[] | null> {
    let stream = streams.get(args.symbol);
    if (!stream) {
      stream = new BybitLiquidationStream({ socketFactory: config.socketFactory, now });
      streams.set(args.symbol, stream);
      stream.start(args.symbol);
    }
    return stream.snapshot();
  }

  return {
    venuePin: (symbol: string, signalCreatedAtMs: number): VenuePin => pinVenue({
      exchange: EX, symbol, instrumentId: `${symbol}-PERP`, marketType: "PERPETUAL",
      quoteCurrency: "USDT", baseCurrency: symbol.replace(/USDT$/, ""),
      priceSource: "BYBIT:/v5/market/kline",
      fundingSource: "BYBIT:/v5/market/funding/history",
      basisSource: "BYBIT:/v5/market/kline(category=spot) + /v5/market/tickers",
      orderBookSource: "BYBIT:/v5/market/orderbook",
      signalCreatedAtMs,
    }),
    fundingIntervalMs: 8 * 3_600_000,
    getOpenInterestHistory,
    getAggressorFlow,
    getOrderBook,
    getSpotReference,
    getLiquidations,
    liquidationStreams: streams,
    invalidate: () => cache.clear(),
    meta: { cacheStats: () => cache.stats },
  };
}

/** Attach optional V3 methods to an existing MarketProvider without replacing it. */
export function attachV3Adapter<T extends MarketProvider>(provider: T, adapter: ReturnType<typeof createBinanceV3Adapter> | ReturnType<typeof createBybitV3Adapter>): T {
  return Object.assign(provider, {
    venuePin: adapter.venuePin,
    fundingIntervalMs: adapter.fundingIntervalMs,
    getOpenInterestHistory: adapter.getOpenInterestHistory,
    getAggressorFlow: adapter.getAggressorFlow,
    getOrderBook: adapter.getOrderBook,
    getSpotReference: adapter.getSpotReference,
    getLiquidations: adapter.getLiquidations,
  });
}
