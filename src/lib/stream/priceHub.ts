/**
 * Server-side centralized market-data streaming hub.
 *
 * ONE feed from the active exchange for the entire universe (never one connection
 * per client, and never one per table row).
 *
 *   PIONEX:   one REST request for all perpetual tickers every 5 seconds
 *             (also the fallback for the others while their socket is silent)
 *   BINANCE:  wss://fstream.binance.com/market/ws/!miniTicker@arr  (all symbols, 1s push)
 *             Without /market in the path the socket opens and stays silent: Binance
 *             ended the old address for market streams on 2026-04-23.
 *   BYBIT, OKX, BITGET, GATE: one socket that sends the pairs it was asked for (FEEDS below)
 *
 * Tickers of 150 pairs are hundreds of messages a second, more than a free server can read. While the candle
 * socket (candleStream.ts) delivers, only the pairs whose every tick matters are followed by ticker: those with
 * an open signal or an open page. The others take their price from their candles, and from one REST request for
 * all pairs when a quiet one has not traded for a while.
 *
 * Responsibilities: live price cache, staleness detection, duplicate-subscription
 * prevention, exponential-backoff reconnection, ping/pong keepalive, bounded
 * memory. It deliberately does NOT trigger indicator recalculation.
 */
import { getRegistry, primaryTrouble, providerById, registryNow, reportNoPrices, setBinanceWsHealth } from "@/lib/providers/registry";
import { restPrices } from "@/lib/providers/binance";
import { feedState } from "./status";

export type LivePricePoint = {
  symbol: string;
  price: number;
  prevPrice: number;
  direction: "UP" | "DOWN" | "FLAT";
  updatedAt: number;
  provider: string;
  /** When the exchange says the price was made. */
  eventAt?: number;
};

/** What a price did since it was last looked at, so that a short spike to a stop or a target is not missed between two looks. */
export type PriceRange = { provider: string; since: number; open: number; high: number; low: number };

type HubState = {
  ws?: WebSocket;
  provider: string;
  transport: "WEBSOCKET" | "REST_POLL" | "NONE";
  pollTimer?: ReturnType<typeof setInterval>;
  pollBusy: boolean;
  connected: boolean;
  /** Last time a current price arrived. An answer to a ping does not count. */
  lastMessageAt: number | null;
  /** Last frame of the socket, as opposed to a REST answer. */
  lastFrameAt: number | null;
  messages: number;
  reconnects: number;
  prices: Map<string, LivePricePoint>;
  maxSymbols: number;
  attempts: number;
  started: boolean;
  subscribed: Set<string>;
  desired: Set<string>;
  /** The scanned pairs, and the pairs open pages asked for with how many asked. Together they are `desired`. */
  listed: string[];
  watched: Map<string, number>;
  /** Pairs with an open signal, and Bitcoin and Ether. */
  urgent: Set<string>;
  /** Last price that came with a candle. */
  candleAt: number;
  pendingSub: Set<string>;
  openedAt: number | null;
  lastPingAt: number;
  gapsFilledAt: number;
  /** The one reconnection that is waiting, and whether one is under way. */
  retry?: ReturnType<typeof setTimeout>;
  connecting: boolean;
  /** Since when this exchange is followed. */
  sinceAt: number;
  ranges: Map<string, PriceRange>;
  outOfOrder: number;
  /** Looks in a row that found no new price. */
  dry: number;
};

const LEADERS = ["BTCUSDT", "ETHUSDT"];
const STALE_MS = 25_000;
/** A socket that says nothing for this long is replaced. */
const SILENT_MS = 30_000;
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
      attempts: 0,
      started: false,
      subscribed: new Set(),
      desired: new Set(),
      listed: [],
      watched: new Map(),
      urgent: new Set(LEADERS),
      candleAt: 0,
      pendingSub: new Set(),
      openedAt: null,
      lastPingAt: 0,
      gapsFilledAt: 0,
      connecting: false,
      sinceAt: Date.now(),
      ranges: new Map(),
      outOfOrder: 0,
      dry: 0,
    };
  }
  return globalForHub.__priceHub;
}

/** Declares which symbols the universe currently needs. */
export function setDesiredSymbols(symbols: string[]) {
  const h = hub();
  h.listed = symbols;
  // An empty list means every pair, so the pairs of open pages must not narrow it.
  h.desired = new Set(symbols.length ? [...h.watched.keys(), ...symbols].slice(0, h.maxSymbols) : []);
}

/** Pairs whose every tick matters, because a stop or a target may be hit between two candle updates. */
export function setUrgentSymbols(symbols: string[]) {
  const h = hub();
  const next = new Set([...LEADERS, ...symbols]);
  if (next.size === h.urgent.size && [...next].every((s) => h.urgent.has(s))) return;
  h.urgent = next;
  subscribe(h);
}
export const isUrgent = (symbol: string) => hub().urgent.has(symbol) || hub().watched.has(symbol);

/** The last price inside a candle that is forming, from the same exchange. */
export function priceFromCandle(provider: string, symbol: string, price: number) {
  const h = hub();
  if (h.provider !== provider) return;
  h.candleAt = Date.now();
  // A ticker is quicker, and a late candle must not undo what it said.
  if (h.desired.has(symbol) && !(FEEDS[provider] && isUrgent(symbol))) accept(h, symbol, price);
}
const candlesCarry = (h: HubState) => Boolean(FEEDS[h.provider]) && Date.now() - h.candleAt < 30_000;

/** Keeps prices coming for pairs a page needs, also after they left the scan. Returns how to end it. */
export function watchPairs(symbols: string[]): () => void {
  const h = hub();
  const change = (by: 1 | -1) => {
    for (const s of symbols) {
      const n = (h.watched.get(s) ?? 0) + by;
      if (n > 0) h.watched.set(s, n);
      else h.watched.delete(s);
    }
    setDesiredSymbols(h.listed);
    subscribe(h);
  };
  change(1);
  let ended = false;
  return () => {
    if (!ended) change(-1);
    ended = true;
  };
}

export function livePrice(symbol: string): LivePricePoint | undefined {
  return hub().prices.get(symbol);
}

/**
 * Prices for open signals of an exchange that is not the active one. Their levels belong
 * to that exchange, so another market's price never stands in for them.
 */
type Side = { askedAt: number; prices: Map<string, LivePricePoint> };
const SIDE_EVERY_MS = 10_000;
const globalForSide = globalThis as typeof globalThis & { __sidePrices?: Map<string, Side> };
const sides = () => (globalForSide.__sidePrices ??= new Map());

/** The price of a pair on one exchange, or on the active one when none is named. */
export function livePriceOn(symbol: string, provider: string | null | undefined): LivePricePoint | undefined {
  const main = livePrice(symbol);
  if (!provider || main?.provider === provider) return main;
  return sides().get(provider)?.prices.get(symbol);
}

/** Every pair's last price in one request. */
async function allPrices(id: string): Promise<Array<{ symbol: string; price: number; time?: number }>> {
  if (id === "BINANCE") return restPrices(); // far lighter than the 24-hour tickers
  return ((await providerById(id)?.listTickers()) ?? []).map((t) => ({ symbol: t.symbol, price: t.lastPrice, time: id === "BYBIT" ? t.ts : undefined }));
}

function acceptablePriceTime(at: number | undefined, now: number): boolean {
  return at === undefined || (Number.isFinite(at) && at > 0 && at <= now + 30_000);
}

const pointFrom = (symbol: string, price: number, before: LivePricePoint | undefined, now: number, provider: string): LivePricePoint => {
  const prevPrice = before?.price ?? price;
  return { symbol, price, prevPrice, direction: price > prevPrice ? "UP" : price < prevPrice ? "DOWN" : "FLAT", updatedAt: now, provider };
};

/** Reads the prices that open signals need from exchanges other than the active one. */
export async function followElsewhere(open: Array<{ symbol: string; provider: string | null }>): Promise<void> {
  const active = hub().provider;
  const wanted = new Map<string, Set<string>>();
  for (const { symbol, provider } of open) {
    if (!provider || provider === active || !providerById(provider)) continue;
    wanted.set(provider, (wanted.get(provider) ?? new Set()).add(symbol));
  }
  for (const id of sides().keys()) if (!wanted.has(id)) sides().delete(id);
  await Promise.all([...wanted].map(async ([id, symbols]) => {
    const side = sides().get(id) ?? { askedAt: 0, prices: new Map() };
    sides().set(id, side);
    if (Date.now() - side.askedAt < SIDE_EVERY_MS) return;
    side.askedAt = Date.now();
    try {
      const rows = await allPrices(id);
      const now = Date.now();
      for (const r of rows) {
        if (!symbols.has(r.symbol) || !Number.isFinite(r.price) || r.price <= 0 || !acceptablePriceTime(r.time, now)) continue;
        const before = side.prices.get(r.symbol);
        const at = Math.min(now, r.time ?? now);
        if (before && at < before.updatedAt) continue;
        side.prices.set(r.symbol, pointFrom(r.symbol, r.price, before, at, id));
      }
    } catch {
      /* the last price grows old, and the signal is then followed from candles */
    }
  }));
}

export function livePrices(): Map<string, LivePricePoint> {
  return hub().prices;
}

/** Highs and lows since the last call. The caller owns them: the next call starts afresh. */
export function takeRanges(): Map<string, PriceRange> {
  const h = hub();
  const out = h.ranges;
  h.ranges = new Map();
  return out;
}

/** Stores one price. False when it is older than the one already held, which it never replaces. */
function accept(h: HubState, symbol: string, price: number, eventAt?: number): boolean {
  if (!(Number.isFinite(price) && price > 0)) return false;
  const now = Date.now();
  if (!acceptablePriceTime(eventAt, now)) return false;
  const cur = h.prices.get(symbol);
  if (eventAt !== undefined && cur?.eventAt !== undefined && eventAt < cur.eventAt) {
    h.outOfOrder++;
    return false;
  }
  // Preserve observation age; delayed quotes must not keep a socket healthy or feed trade ranges.
  const updatedAt = Math.min(now, eventAt ?? now);
  const fresh = now - updatedAt <= STALE_MS;
  if (!fresh && cur) return false;
  h.prices.set(symbol, { ...pointFrom(symbol, price, cur, updatedAt, h.provider), eventAt: eventAt ?? cur?.eventAt });
  if (!fresh) return false;
  h.lastMessageAt = now;
  if (!h.desired.size || h.desired.has(symbol)) {
    const range = h.ranges.get(symbol);
    if (!range) h.ranges.set(symbol, { provider: h.provider, since: now, open: price, high: price, low: price });
    else {
      range.high = Math.max(range.high, price);
      range.low = Math.min(range.low, price);
    }
  }
  return true;
}

/** The prices of the pairs that are followed now. An exchange may push many more. */
export function wantedPrices(): Map<string, LivePricePoint> {
  const h = hub();
  return new Map([...h.desired].flatMap((s) => (h.prices.has(s) ? [[s, h.prices.get(s)!] as const] : [])));
}

export function priceHubStats() {
  const h = hub();
  const now = Date.now();
  const transport: "WEBSOCKET" | "REST_POLL" | "NONE" =
    h.transport === "WEBSOCKET" ? "WEBSOCKET" : h.transport === "REST_POLL" ? "REST_POLL" : h.ws && h.connected ? "WEBSOCKET" : "NONE";
  let stale = 0;
  // Only pairs that are followed now. Others stay in memory after leaving the list, and nobody uses their price.
  const followed = h.desired.size ? wantedPrices() : h.prices;
  for (const p of followed.values()) if (now - p.updatedAt > STALE_MS) stale++;
  return {
    provider: h.provider,
    transport,
    connected: h.connected || transport === "REST_POLL",
    lastMessageAt: h.lastMessageAt,
    messages: h.messages,
    reconnects: h.reconnects,
    symbols: followed.size,
    staleSymbols: stale,
    staleThresholdMs: STALE_MS,
    desired: h.desired.size,
    stalePriceAgeMs: h.lastMessageAt ? now - h.lastMessageAt : null,
    outOfOrder: h.outOfOrder,
    /** What a page may call these prices. */
    state: feedState({ now, lastPriceAt: h.lastMessageAt, sinceAt: h.sinceAt, failover: registryNow()?.failover ?? false, staleMs: STALE_MS }),
    primary: registryNow()?.primary.id ?? null,
    failover: registryNow()?.failover ?? false,
    trouble: primaryTrouble(),
  };
}

const BINANCE_WS = process.env.BINANCE_WS_URL ?? "wss://fstream.binance.com/market/ws/!miniTicker@arr";

/** Opens the socket of one exchange. `read` stores the prices of a frame and says whether there were any. */
function open(h: HubState, url: string, provider: string, opened: () => void, read: (data: never) => boolean) {
  const ws = new WebSocket(url);
  h.ws = ws;
  h.provider = provider;
  h.openedAt = Date.now(); // an attempt that never opens is given up like a silent socket
  ws.onopen = () => {
    if (h.ws !== ws) return ws.close();
    h.connected = true;
    h.lastFrameAt = null;
    h.openedAt = Date.now(); // starts the silence timer even if no price ever arrives
    h.lastPingAt = Date.now();
    h.subscribed.clear();
    opened();
  };
  ws.onmessage = (ev) => {
    if (h.ws !== ws) return; // a socket that was replaced has nothing to add
    h.messages++;
    try {
      if (!read(JSON.parse(String(ev.data)) as never)) return;
    } catch {
      return; // malformed frame
    }
    h.lastFrameAt = Date.now();
    // Only prices show that a connection works. One that opens and stays silent keeps its growing delay.
    h.attempts = 0;
    if (provider === "BINANCE") setBinanceWsHealth("UP");
  };
  ws.onerror = () => {
    if (h.ws === ws) h.connected = false;
  };
  ws.onclose = () => {
    if (h.ws !== ws) return;
    h.ws = undefined;
    h.connected = false;
    if (provider === "BINANCE") setBinanceWsHealth("DOWN");
    scheduleReconnect();
  };
}

function connectBinance(h: HubState) {
  open(h, BINANCE_WS, "BINANCE", () => {}, (data: Array<{ s: string; c: string; E: number }> | { s: string; c: string; E: number }) => {
    let any = false;
    for (const r of Array.isArray(data) ? data : [data]) if (r?.s && r.c) any = accept(h, r.s, Number(r.c), Number(r.E) || undefined) || any;
    // Bound memory: drop symbols that are no longer part of the universe.
    if (h.prices.size > h.maxSymbols * 1.5) {
      for (const k of [...h.prices.keys()]) {
        if (!h.desired.has(k)) h.prices.delete(k);
        if (h.prices.size <= h.maxSymbols) break;
      }
    }
    return any;
  });
}

/** An exchange whose socket sends only the pairs it was asked for. */
type Feed = {
  url: string;
  /** Its name for a pair, and the pair again. */
  topic: (symbol: string) => string;
  message: (op: "subscribe" | "unsubscribe", topics: string[]) => unknown;
  /** Pairs are spread over this many messages. One wrong name can refuse the whole message it is in; too many messages end the connection. */
  maxMessages: number;
  ping: () => string;
  /** The prices in a frame. */
  read: (msg: never, h: HubState) => Array<{ symbol: string; price: number; at?: number }>;
};

const okxPair = (id: string) => `${id.replace(/-USDT-SWAP$/, "")}USDT`;
const FEEDS: Record<string, Feed> = {
  BYBIT: {
    url: "wss://stream.bybit.com/v5/public/linear",
    topic: (s) => `tickers.${s}`,
    message: (op, args) => ({ op, args }),
    maxMessages: 400,
    ping: () => '{"op":"ping"}',
    read: (msg: { topic?: string; ts?: number; data?: { lastPrice?: string } }, h) => {
      if (!msg.topic?.startsWith("tickers.") || !msg.data) return [];
      const symbol = msg.topic.slice("tickers.".length);
      // Updates carry only the fields that changed, so one without a price confirms the last price.
      const price = msg.data.lastPrice ? Number(msg.data.lastPrice) : h.prices.get(symbol)?.price;
      return price === undefined ? [] : [{ symbol, price, at: msg.ts }];
    },
  },
  OKX: {
    url: "wss://ws.okx.com:443/ws/v5/public",
    topic: (s) => `${s.replace(/USDT$/, "")}-USDT-SWAP`,
    message: (op, ids) => ({ op, args: ids.map((instId) => ({ channel: "tickers", instId })) }),
    maxMessages: 60, // 480 an hour are allowed
    ping: () => "ping",
    read: (msg: { event?: string; data?: Array<{ instId: string; last: string; ts: string }> }) => (msg.event ? [] : (msg.data ?? [])).map((d) => ({ symbol: okxPair(d.instId), price: Number(d.last), at: Number(d.ts) || undefined })),
  },
  BITGET: {
    url: "wss://ws.bitget.com/v2/ws/public",
    topic: (s) => s,
    message: (op, ids) => ({ op, args: ids.map((instId) => ({ instType: "USDT-FUTURES", channel: "ticker", instId })) }),
    maxMessages: 6, // more than ten in a second end the connection
    ping: () => "ping",
    read: (msg: { event?: string; data?: Array<{ instId: string; lastPr: string; ts: string }> }) => (msg.event ? [] : (msg.data ?? [])).map((d) => ({ symbol: d.instId, price: Number(d.lastPr), at: Number(d.ts) || undefined })),
  },
  GATE: {
    url: "wss://fx-ws.gateio.ws/v4/ws/usdt",
    topic: (s) => `${s.replace(/USDT$/, "")}_USDT`,
    message: (event, payload) => ({ time: Math.floor(Date.now() / 1000), channel: "futures.tickers", event, payload }),
    maxMessages: 60,
    ping: () => JSON.stringify({ time: Math.floor(Date.now() / 1000), channel: "futures.ping" }),
    read: (msg: { event?: string; channel?: string; time_ms?: number; result?: Array<{ contract: string; last: string }> }) =>
      msg.event !== "update" || msg.channel !== "futures.tickers" ? [] : (msg.result ?? []).map((d) => ({ symbol: d.contract.replace(/_USDT$/, "USDT"), price: Number(d.last), at: msg.time_ms })),
  },
};

/** Asks for the pairs that are wanted and not yet subscribed, and ends those that left the list. */
function subscribe(h: HubState) {
  const feed = FEEDS[h.provider];
  if (!feed || h.ws?.readyState !== WebSocket.OPEN) return;
  const topics = new Set((candlesCarry(h) ? [...h.desired].filter(isUrgent) : [...h.desired]).map(feed.topic));
  const send = (op: "subscribe" | "unsubscribe", list: string[]) => {
    const size = Math.ceil(list.length / feed.maxMessages);
    for (let i = 0; i < list.length; i += size) h.ws?.send(JSON.stringify(feed.message(op, list.slice(i, i + size))));
  };
  const added = [...topics].filter((x) => !h.subscribed.has(x));
  // Pairs that left the list would otherwise be sent for as long as the socket lives.
  const gone = topics.size ? [...h.subscribed].filter((x) => !topics.has(x)) : [];
  send("subscribe", added);
  send("unsubscribe", gone);
  for (const x of added) h.subscribed.add(x);
  for (const x of gone) h.subscribed.delete(x);
}

function connectFeed(h: HubState, id: string) {
  const feed = FEEDS[id];
  open(h, feed.url, id, () => subscribe(h), (msg) => {
    let any = false;
    for (const r of feed.read(msg, h)) any = accept(h, r.symbol, r.price, r.at) || any;
    return any;
  });
}

/** Plans one reconnection, each later than the one before. While one waits, another is not added. */
function scheduleReconnect() {
  const h = hub();
  if (!h.started || h.retry) return;
  h.reconnects++;
  h.attempts++;
  h.retry = setTimeout(() => {
    h.retry = undefined;
    void connect();
  }, Math.min(MAX_BACKOFF, 1000 * 2 ** h.attempts) + Math.random() * 500);
}

async function connect() {
  const h = hub();
  if (!h.started || h.connecting || (h.ws && h.ws.readyState <= WebSocket.OPEN)) return;
  h.connecting = true;
  try {
    // The exchange may change while this waits, so it is read last, and only one connection is opened.
    const active = (await getRegistry()).active.id;
    if (!h.started) return;
    // Prices only ever come from the exchange whose candles produced the signals.
    if (h.provider !== active) forget(h, active);
    if (active === "BINANCE") connectBinance(h);
    else if (FEEDS[active]) connectFeed(h, active);
    // Pionex is polled over REST.
  } catch {
    h.connected = false;
    scheduleReconnect();
  } finally {
    h.connecting = false;
  }
}

/** Leaves the old exchange: its socket and its prices belong to another market. */
function forget(h: HubState, id: string) {
  const old = h.ws;
  h.ws = undefined;
  if (old) {
    old.onclose = null;
    old.onerror = null;
    old.close();
  }
  clearTimeout(h.retry);
  h.retry = undefined;
  h.attempts = 0;
  h.prices.clear();
  h.ranges.clear();
  h.subscribed.clear();
  h.connected = false;
  h.lastFrameAt = null;
  h.lastMessageAt = null;
  h.sinceAt = Date.now();
  h.dry = 0;
  h.gapsFilledAt = Date.now(); // the new socket gets a minute first
  h.provider = id;
}

const GAP_MS = 45_000;

/** A socket can be busy and still say nothing about some pairs. Those are read over REST, all in one request. */
async function fillGaps(h: HubState, id: string) {
  const now = Date.now();
  // Quiet pairs send no candle for up to a minute, so without their tickers they are read before their price counts as old.
  const [gap, every] = candlesCarry(h) ? [12_000, 10_000] : [GAP_MS, 60_000];
  const old = (s: string) => now - (h.prices.get(s)?.updatedAt ?? 0) > gap;
  if (now - h.gapsFilledAt < every || ![...h.desired].some(old)) return;
  h.gapsFilledAt = now;
  for (const r of await allPrices(id)) {
    if (h.provider === id && h.desired.has(r.symbol) && old(r.symbol) && r.price > 0) accept(h, r.symbol, r.price, r.time);
  }
}

/** An exchange can answer and still give no price. After a minute without one, by socket or by REST, another takes over. */
const NO_PRICE_MS = 60_000;
function noticeSilence(h: HubState) {
  const silent = Date.now() - (h.lastMessageAt ?? h.sinceAt);
  h.dry = silent > STALE_MS ? h.dry + 1 : 0;
  // Several looks, because after the server slept the last price is old through no fault of the exchange.
  if (h.dry < 3 || silent < NO_PRICE_MS || !h.desired.size || !providerById(h.provider)) return;
  h.dry = 0;
  reportNoPrices(h.provider);
}

/** REST prices, used on exchanges without a socket here and whenever the socket is silent. */
async function pollOnce() {
  const h = hub();
  if (!h.started || h.pollBusy) return;
  h.pollBusy = true;
  try {
    const { active, activeStatus } = await getRegistry();
    if (!h.started) return;
    if (h.provider !== active.id) {
      forget(h, active.id);
      void connect();
    }
    const streaming = h.ws !== undefined && h.lastFrameAt !== null && Date.now() - h.lastFrameAt < 15_000;
    if (streaming) {
      h.transport = "WEBSOCKET";
      await fillGaps(h, active.id);
      return;
    }
    // Binance's archive holds no live price, and its spot price is not the futures price.
    if (activeStatus === "DEGRADED" || activeStatus === "DISCONNECTED") {
      h.transport = "NONE";
      return;
    }
    const rows = await allPrices(active.id);
    if (!h.started || h.provider !== active.id) return; // the exchange changed while its answer was under way
    let fresh = false;
    for (const t of rows) if (!h.desired.size || h.desired.has(t.symbol)) fresh = accept(h, t.symbol, t.price, t.time) || fresh;
    if (fresh) {
      h.connected = true;
      h.messages++;
      h.transport = "REST_POLL";
    }
  } catch {
    /* staleness detection covers a failed poll */
  } finally {
    h.pollBusy = false;
    noticeSilence(h);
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

export function stopPriceHub() {
  const h = hub();
  h.started = false;
  clearInterval(h.pollTimer);
  h.pollTimer = undefined;
  forget(h, "");
}

/** Keepalive + stale detection loop. Returns updated stats. */
export function tickPriceHub() {
  const h = hub();
  const now = Date.now();
  subscribe(h);
  if (h.started && h.ws && h.connected && FEEDS[h.provider] && now - h.lastPingAt > 20_000) {
    try {
      h.ws.send(FEEDS[h.provider].ping());
      h.lastPingAt = now;
    } catch {
      /* ignore */
    }
  }
  const heard = h.lastFrameAt ?? h.openedAt;
  if (h.started && h.ws && heard && now - heard > SILENT_MS) {
    const silent = h.ws;
    h.ws = undefined; // first, so that its closing is not taken for another loss
    h.connected = false;
    h.lastFrameAt = h.openedAt = null;
    if (h.provider === "BINANCE") setBinanceWsHealth("DOWN");
    try {
      silent.close();
    } catch {
      /* it is gone already */
    }
    scheduleReconnect();
  }
  return priceHubStats();
}
