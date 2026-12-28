/**
 * Server-side centralized market-data streaming hub.
 *
 * ONE feed from the active exchange for the entire universe (never one connection
 * per client, and never one per table row).
 *
 *   PIONEX:   one REST request for all perpetual tickers every 5 seconds
 *             (also the fallback for the others while their socket is silent)
 *   BINANCE:  wss://fstream.binance.com/ws/!miniTicker@arr  (all symbols, 1s push)
 *             fallback per-symbol <symbol>@markPrice for a bounded set
 *   BYBIT:    wss://stream.bybit.com/v5/public/linear  tickers.<SYM> (standby only)
 *   OKX:      wss://ws.okx.com:8443/ws/v5/public  tickers channel (standby only)
 *
 * Responsibilities: live price cache, staleness detection, duplicate-subscription
 * prevention, exponential-backoff reconnection, ping/pong keepalive, bounded
 * memory. It deliberately does NOT trigger indicator recalculation.
 */
import { getRegistry, setBinanceWsHealth } from "@/lib/providers/registry";
import { restPrices } from "@/lib/providers/binance";

export type LivePricePoint = {
  symbol: string;
  price: number;
  prevPrice: number;
  direction: "UP" | "DOWN" | "FLAT";
  updatedAt: number;
  provider: string;
};

type HubState = {
  ws?: WebSocket;
  provider: string;
  transport: "WEBSOCKET" | "REST_POLL" | "NONE";
  pollTimer?: ReturnType<typeof setInterval>;
  pollBusy: boolean;
  connected: boolean;
  lastMessageAt: number | null;
  /** Last frame of the socket, as opposed to a REST answer. */
  lastFrameAt: number | null;
  messages: number;
  reconnects: number;
  prices: Map<string, LivePricePoint>;
  maxSymbols: number;
  backoff: number;
  attempts: number;
  started: boolean;
  subscribed: Set<string>;
  desired: Set<string>;
  pendingSub: Set<string>;
  lastPingAt: number;
};

const STALE_MS = 25_000;
const MAX_BACKOFF = 60_000;

const globalForHub = globalThis as typeof globalThis & { __priceHub?: HubState };

function hub(): HubState {
  if (!globalForHub.__priceHub) {
    globalForHub.__priceHub = {
      provider: "—",
      transport: "NONE",
      pollBusy: false,
      connected: false,
      lastMessageAt: null,
      lastFrameAt: null,
      messages: 0,
      reconnects: 0,
      prices: new Map(),
      maxSymbols: 400,
      backoff: 1000,
      attempts: 0,
      started: false,
      subscribed: new Set(),
      desired: new Set(),
      pendingSub: new Set(),
      lastPingAt: 0,
    };
  }
  return globalForHub.__priceHub;
}

/** Declares which symbols the universe currently needs. */
export function setDesiredSymbols(symbols: string[]) {
  const h = hub();
  h.desired = new Set(symbols.slice(0, h.maxSymbols));
}

export function livePrice(symbol: string): LivePricePoint | undefined {
  return hub().prices.get(symbol);
}

export function livePrices(): Map<string, LivePricePoint> {
  return hub().prices;
}

export function priceHubStats() {
  const h = hub();
  const now = Date.now();
  const transport: "WEBSOCKET" | "REST_POLL" | "NONE" =
    h.transport === "WEBSOCKET" ? "WEBSOCKET" : h.transport === "REST_POLL" ? "REST_POLL" : h.ws && h.connected ? "WEBSOCKET" : "NONE";
  let stale = 0;
  for (const p of h.prices.values()) if (now - p.updatedAt > STALE_MS) stale++;
  return {
    provider: h.provider,
    transport,
    connected: h.connected || transport === "REST_POLL",
    lastMessageAt: h.lastMessageAt,
    messages: h.messages,
    reconnects: h.reconnects,
    symbols: h.prices.size,
    staleSymbols: stale,
    staleThresholdMs: STALE_MS,
    desired: h.desired.size,
    stalePriceAgeMs: h.lastMessageAt ? now - h.lastMessageAt : null,
  };
}

function connectBinance(h: HubState) {
  const url = "wss://fstream.binance.com/ws/!miniTicker@arr";
  const ws = new WebSocket(url);
  h.ws = ws;
  h.provider = "BINANCE";

  ws.onopen = () => {
    h.connected = true;
    h.lastFrameAt = Date.now(); // starts the silence timer even if no price ever arrives
    h.backoff = 1000;
    h.attempts = 0;
    h.lastPingAt = Date.now();
    setBinanceWsHealth("UP");
  };
  ws.onmessage = (ev) => {
    h.lastMessageAt = h.lastFrameAt = Date.now();
    h.messages++;
    try {
      const data = JSON.parse(String(ev.data)) as
        | { e: string; s: string; c: string; E: number }
        | Array<{ s: string; c: string; E: number }>;
      const rows = Array.isArray(data) ? data : [data];
      const now = Date.now();
      for (const r of rows) {
        if (!r?.s || !r?.c) continue;
        const price = Number(r.c);
        if (!Number.isFinite(price)) continue;
        const cur = h.prices.get(r.s);
        const prev = cur ? cur.price : price;
        h.prices.set(r.s, {
          symbol: r.s,
          price,
          prevPrice: prev,
          direction: !cur ? "FLAT" : price > prev ? "UP" : price < prev ? "DOWN" : "FLAT",
          updatedAt: now,
          provider: "BINANCE",
        });
      }
      // Bound memory: drop symbols that are no longer part of the universe.
      if (h.prices.size > h.maxSymbols * 1.5) {
        for (const k of [...h.prices.keys()]) {
          if (!h.desired.has(k)) h.prices.delete(k);
          if (h.prices.size <= h.maxSymbols) break;
        }
      }
    } catch {
      /* ignore malformed frame */
    }
  };
  ws.onerror = () => {
    h.connected = false;
  };
  ws.onclose = () => {
    if (h.ws !== ws) return;
    h.connected = false;
    setBinanceWsHealth("DOWN");
    scheduleReconnect();
  };
}

/** Asks for the pairs that are wanted and not yet subscribed, ten per message. */
function subscribeBybit(h: HubState) {
  if (h.provider !== "BYBIT" || h.ws?.readyState !== WebSocket.OPEN) return;
  const missing = [...h.desired].map((s) => `tickers.${s}`).filter((x) => !h.subscribed.has(x));
  for (let i = 0; i < missing.length; i += 10) h.ws.send(JSON.stringify({ op: "subscribe", args: missing.slice(i, i + 10) }));
  for (const x of missing) h.subscribed.add(x);
}

function connectBybit(h: HubState) {
  const url = "wss://stream.bybit.com/v5/public/linear";
  const ws = new WebSocket(url);
  h.ws = ws;
  h.provider = "BYBIT";
  ws.onopen = () => {
    h.connected = true;
    h.lastFrameAt = Date.now(); // starts the silence timer even if no price ever arrives
    h.backoff = 1000;
    h.attempts = 0;
    h.lastPingAt = Date.now();
    h.subscribed.clear();
    subscribeBybit(h);
  };
  ws.onmessage = (ev) => {
    h.lastMessageAt = h.lastFrameAt = Date.now();
    h.messages++;
    try {
      const data = JSON.parse(String(ev.data)) as {
        topic?: string;
        data?: { symbol?: string; lastPrice?: string };
        ping?: string;
      };
      if (data.ping) return;
      if (!data.topic?.startsWith("tickers.") || !data.data?.lastPrice) return;
      const symbol = data.topic.replace("tickers.", "");
      const price = Number(data.data.lastPrice);
      if (!Number.isFinite(price)) return;
      const cur = h.prices.get(symbol);
      const prev = cur ? cur.price : price;
      h.prices.set(symbol, {
        symbol,
        price,
        prevPrice: prev,
        direction: !cur ? "FLAT" : price > prev ? "UP" : price < prev ? "DOWN" : "FLAT",
        updatedAt: Date.now(),
        provider: "BYBIT",
      });
    } catch {
      /* ignore */
    }
  };
  ws.onclose = () => {
    if (h.ws !== ws) return;
    h.connected = false;
    scheduleReconnect();
  };
}

function connectOkx(h: HubState) {
  const url = "wss://ws.okx.com:8443/ws/v5/public";
  const ws = new WebSocket(url);
  h.ws = ws;
  h.provider = "OKX";
  ws.onopen = () => {
    h.connected = true;
    h.lastFrameAt = Date.now(); // starts the silence timer even if no price ever arrives
    h.backoff = 1000;
    h.attempts = 0;
    h.lastPingAt = Date.now();
    const args = [...h.desired].slice(0, 200).map((s) => `${s.replace(/USDT$/, "")}-USDT-SWAP`);
    if (args.length) ws.send(JSON.stringify({ op: "subscribe", args: args.map((id) => ({ channel: "tickers", instId: id })) }));
    h.subscribed = new Set(args);
  };
  ws.onmessage = (ev) => {
    h.lastMessageAt = h.lastFrameAt = Date.now();
    h.messages++;
    try {
      const data = JSON.parse(String(ev.data)) as {
        event?: string;
        arg?: { channel: string };
        data?: Array<{ instId: string; last: string; ts: string }>;
      };
      if (data.event) return;
      if (!data.data) return;
      for (const d of data.data) {
        const price = Number(d.last);
        if (!Number.isFinite(price)) continue;
        const symbol = `${d.instId.replace(/-USDT-SWAP$/, "")}USDT`;
        const cur = h.prices.get(symbol);
        const prev = cur ? cur.price : price;
        h.prices.set(symbol, {
          symbol,
          price,
          prevPrice: prev,
          direction: !cur ? "FLAT" : price > prev ? "UP" : price < prev ? "DOWN" : "FLAT",
          updatedAt: Number(d.ts) || Date.now(),
          provider: "OKX",
        });
      }
    } catch {
      /* ignore */
    }
  };
  ws.onclose = () => {
    if (h.ws !== ws) return;
    h.connected = false;
    scheduleReconnect();
  };
}

function scheduleReconnect() {
  const h = hub();
  if (!h.started) return;
  h.reconnects++;
  h.attempts++;
  const delay = Math.min(MAX_BACKOFF, h.backoff * 2 ** h.attempts + Math.random() * 500);
  setTimeout(() => void connect(), delay);
}

async function connect() {
  const h = hub();
  if (!h.started) return;
  if (h.ws && h.ws.readyState <= WebSocket.OPEN) return;
  try {
    const registry = await getRegistry();
    const active = registry.active.id;
    // Prices only ever come from the exchange whose candles produced the signals.
    if (active === "BINANCE") connectBinance(h);
    else if (active === "BYBIT") connectBybit(h);
    else if (active === "OKX") connectOkx(h);
    else h.provider = active; // polled over REST
  } catch {
    h.connected = false;
    setTimeout(() => scheduleReconnect(), 5000);
  }
}

/** Follows a change of exchange: the old socket and its prices belong to another market. */
function switchTo(h: HubState, id: string) {
  const old = h.ws;
  h.ws = undefined;
  if (old) {
    old.onclose = null;
    old.onerror = null;
    old.close();
  }
  h.prices.clear();
  h.subscribed.clear();
  h.connected = false;
  h.lastFrameAt = null;
  h.lastMessageAt = null;
  h.provider = id;
  void connect();
}

/** REST prices, used on exchanges without a socket here and whenever the socket is silent. */
async function pollOnce() {
  const h = hub();
  if (h.pollBusy) return;
  h.pollBusy = true;
  try {
    const { active, activeStatus } = await getRegistry();
    if (h.provider !== active.id) switchTo(h, active.id);
    const streaming = h.ws !== undefined && h.lastFrameAt !== null && Date.now() - h.lastFrameAt < 15_000;
    if (streaming) {
      h.transport = "WEBSOCKET";
      return;
    }
    // Binance's archive holds no live price, and its spot price is not the futures price.
    if (activeStatus === "DEGRADED" || activeStatus === "DISCONNECTED") {
      h.transport = "NONE";
      return;
    }
    const rows = active.id === "BINANCE" ? (await restPrices()).map((p) => ({ symbol: p.symbol, lastPrice: p.price, ts: p.time })) : await active.listTickers();
    const now = Date.now();
    for (const t of rows) {
      if (h.desired.size && !h.desired.has(t.symbol)) continue;
      const prev = h.prices.get(t.symbol)?.price ?? t.lastPrice;
      h.prices.set(t.symbol, {
        symbol: t.symbol, price: t.lastPrice, prevPrice: prev, direction: t.lastPrice > prev ? "UP" : t.lastPrice < prev ? "DOWN" : "FLAT", updatedAt: now, provider: active.id,
      });
    }
    h.connected = true;
    h.lastMessageAt = now;
    h.messages++;
    h.transport = "REST_POLL";
  } catch {
    /* staleness detection covers a failed poll */
  } finally {
    h.pollBusy = false;
  }
}

export function startPriceHub(symbols?: string[]) {
  const h = hub();
  if (symbols?.length) setDesiredSymbols(symbols);
  if (h.started) return priceHubStats();
  h.started = true;
  void connect();
  h.pollTimer = setInterval(() => void pollOnce(), 5000);
  void pollOnce();
  return priceHubStats();
}

/** Keepalive + stale detection loop. Returns updated stats. */
export function tickPriceHub() {
  const h = hub();
  const now = Date.now();
  subscribeBybit(h);
  if (h.started && h.ws && h.provider === "BYBIT" && now - h.lastPingAt > 20_000) {
    try {
      h.ws.send(JSON.stringify({ op: "ping" }));
      h.lastPingAt = now;
    } catch {
      /* ignore */
    }
  }
  if (h.started && h.ws && h.lastFrameAt && now - h.lastFrameAt > STALE_MS * 3) {
    h.connected = false;
    h.lastFrameAt = null;
    try {
      h.ws?.close();
    } catch {
      /* ignore */
    }
    h.ws = undefined;
    scheduleReconnect();
  }
  return priceHubStats();
}
