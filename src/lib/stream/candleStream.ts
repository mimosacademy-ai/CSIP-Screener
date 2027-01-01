/**
 * Live 15-minute candles of every followed pair, from the exchange that is in use.
 *
 * One socket carries all pairs. A closed candle goes to the scanner as it is; the candle that is still
 * forming is kept apart and is only ever used for a preview, never for a signal. Whatever the socket misses,
 * during a reconnection or before it was opened, is read over REST by engine/candles.ts.
 */
import { TF_MS } from "@/lib/config";
import { log } from "@/lib/health";
import { getRegistry } from "@/lib/providers/registry";
import type { Candle } from "@/lib/providers/types";
import { priceFromCandle } from "./priceHub";
import { BASE_TF, CANDLE_FEEDS, type CandleFeed, soundCandle } from "./candleFeeds";

const STEP = TF_MS[BASE_TF];
/** A day of quarters, so that a daily candle can be put together, and a little more. */
const KEPT = 100;
/** Together the pairs send dozens of messages a second. This long without one means the connection is dead. */
const SILENT_MS = 30_000;
/** Quiet pairs are repeated by the exchange about once a minute. After three without a word the pair counts as not received. */
export const PAIR_SILENT_MS = 180_000;
/** A pair that stays silent is asked for again, at most this often. */
const ASK_AGAIN_MS = 10 * 60_000;
const PING_MS = 20_000;
const MAX_BACKOFF = 60_000;

type Pair = { closed: Map<number, Candle>; forming: Candle | null; at: number };
type State = {
  provider: string;
  feed: CandleFeed | null;
  ws?: WebSocket;
  connected: boolean;
  started: boolean;
  connecting: boolean;
  wanted: string[];
  /** Topic by pair, as asked for on this connection, and when. */
  asked: Map<string, number>;
  pairs: Map<string, Pair>;
  openedAt: number;
  lastMessageAt: number | null;
  lastPingAt: number;
  messages: number;
  closedCandles: number;
  malformed: number;
  reconnects: number;
  attempts: number;
  retry?: ReturnType<typeof setTimeout>;
  lastError: string | null;
};

const g = globalThis as typeof globalThis & { __candleStream?: State };
const state = (): State =>
  (g.__candleStream ??= {
    provider: "", feed: null, connected: false, started: false, connecting: false, wanted: [], asked: new Map(), pairs: new Map(), openedAt: 0, lastMessageAt: null, lastPingAt: 0,
    messages: 0, closedCandles: 0, malformed: 0, reconnects: 0, attempts: 0, lastError: null,
  });

const disabled = () => process.env.CANDLE_STREAM === "0";

/** Stores what a frame brought. Exported for the tests, which feed it real frames. */
export function acceptFrame(text: string, now = Date.now()): void {
  const s = state();
  if (!s.feed) return;
  s.messages++;
  let updates;
  try {
    updates = s.feed.read(text);
  } catch {
    s.malformed++;
    return;
  }
  for (const u of updates) {
    if (!soundCandle(u.candle) || u.candle.openTimeMs > now || (u.closed && u.candle.closeTimeMs > now + 3_000)) {
      s.malformed++;
      continue;
    }
    // Only candles show that the connection works. An answer to a ping does not count.
    s.lastMessageAt = now;
    s.attempts = 0;
    const p = s.pairs.get(u.symbol) ?? { closed: new Map(), forming: null, at: 0 };
    s.pairs.set(u.symbol, p);
    p.at = now;
    if (!u.closed) {
      // Late forming frames must not refresh the live price or replace the preview.
      if (u.candle.openTimeMs <= now && u.candle.closeTimeMs >= now && !p.closed.has(u.candle.openTimeMs)
        && (!p.forming || u.candle.openTimeMs >= p.forming.openTimeMs)) {
        priceFromCandle(s.provider, u.symbol, u.candle.close);
        p.forming = u.candle;
      }
      continue;
    }
    // An exchange may confirm a candle a moment before its end by our clock; it is closed all the same.
    if (!p.closed.has(u.candle.openTimeMs)) s.closedCandles++;
    p.closed.set(u.candle.openTimeMs, u.candle);
    if (p.forming && p.forming.openTimeMs <= u.candle.openTimeMs) p.forming = null;
    if (p.closed.size > KEPT) p.closed.delete(Math.min(...p.closed.keys()));
  }
}

/** A closed quarter of one pair, only from the exchange that is asked about. */
export function streamedQuarter(provider: string, symbol: string, openMs: number): Candle | undefined {
  const s = state();
  return s.provider === provider ? s.pairs.get(symbol)?.closed.get(openMs) : undefined;
}

/** The candle that is still forming, for a preview. Null when it is old or belongs to another exchange. */
export function formingCandle(provider: string, symbol: string, now = Date.now()): { candle: Candle; at: number } | null {
  const s = state();
  const p = s.provider === provider ? s.pairs.get(symbol) : undefined;
  if (!p?.forming || now - p.at > PAIR_SILENT_MS || p.forming.openTimeMs !== Math.floor(now / STEP) * STEP) return null;
  return { candle: p.forming, at: p.at };
}

function leave(s: State, provider: string) {
  drop(s);
  clearTimeout(s.retry);
  s.retry = undefined;
  s.attempts = 0;
  s.pairs.clear(); // they belong to another market
  s.lastMessageAt = null;
  s.provider = provider;
  s.feed = CANDLE_FEEDS[provider] ?? null;
}

function drop(s: State) {
  const old = s.ws;
  s.ws = undefined; // first, so that its closing is not taken for another loss
  s.connected = false;
  s.asked.clear();
  try {
    old?.close();
  } catch {
    /* it is gone already */
  }
}

function scheduleReconnect(s: State) {
  if (!s.started || s.retry) return;
  s.reconnects++;
  s.attempts++;
  s.retry = setTimeout(() => {
    s.retry = undefined;
    void connect();
  }, Math.min(MAX_BACKOFF, 1000 * 2 ** s.attempts) + Math.random() * 1000);
}

function subscribe(s: State, now = Date.now()) {
  const { feed, ws } = s;
  if (!feed || ws?.readyState !== WebSocket.OPEN) return;
  const wanted = s.wanted.slice(0, feed.maxStreams);
  const want = new Set(wanted);
  const send = (op: "subscribe" | "unsubscribe", symbols: string[]) => {
    const size = Math.ceil(symbols.length / feed.maxMessages);
    for (let i = 0; i < symbols.length; i += size) ws.send(JSON.stringify(feed.message(op, symbols.slice(i, i + size).map(feed.topic))));
  };
  const gone = [...s.asked.keys()].filter((x) => !want.has(x));
  const quiet = (x: string) => now - Math.max(s.pairs.get(x)?.at ?? 0, s.asked.get(x) ?? 0) > ASK_AGAIN_MS;
  const added = wanted.filter((x) => !s.asked.has(x) || quiet(x));
  if (gone.length) send("unsubscribe", gone);
  if (added.length) send("subscribe", added);
  for (const x of gone) {
    s.asked.delete(x);
    s.pairs.delete(x);
  }
  for (const x of added) s.asked.set(x, now);
}

async function connect() {
  const s = state();
  if (!s.started || s.connecting || (s.ws && s.ws.readyState <= WebSocket.OPEN)) return;
  s.connecting = true;
  try {
    const { active, activeStatus } = await getRegistry();
    if (!s.started) return;
    if (s.provider !== active.id) leave(s, active.id);
    // Without REST there is no history to add a candle to.
    if (!s.feed || activeStatus === "DEGRADED" || activeStatus === "DISCONNECTED") return;
    const ws = new WebSocket(s.feed.url);
    s.ws = ws;
    s.openedAt = Date.now();
    ws.onopen = () => {
      if (s.ws !== ws) return ws.close();
      s.connected = true;
      s.openedAt = s.lastPingAt = Date.now();
      s.asked.clear();
      subscribe(s);
    };
    ws.onmessage = (ev) => {
      if (s.ws === ws) acceptFrame(String(ev.data));
    };
    ws.onerror = (ev) => {
      if (s.ws === ws) s.lastError = (ev as ErrorEvent).message || "The connection failed";
    };
    ws.onclose = (ev) => {
      if (s.ws !== ws) return;
      s.lastError = `Closed by the exchange (${ev.code})`;
      drop(s);
      scheduleReconnect(s);
    };
  } catch (err) {
    s.lastError = (err as Error).message;
    scheduleReconnect(s);
  } finally {
    s.connecting = false;
  }
}

/** Follows these pairs from now on, and no others. */
export function startCandleStream(symbols: string[]) {
  if (disabled()) return;
  const s = state();
  s.wanted = [...new Set(symbols)];
  s.started = true;
  if (s.ws) subscribe(s);
  else if (!s.retry) void connect();
}

/** Closes the socket and forgets everything. For the tests and for shutting down. */
export function stopCandleStream() {
  const s = state();
  s.started = false;
  leave(s, "");
  s.wanted = [];
}

/** Keeps the connection alive, replaces a dead one, and follows a change of exchange. Called every second. */
export function tickCandleStream(now = Date.now()) {
  const s = state();
  if (!s.started || disabled()) return;
  void getRegistry().then(({ active }) => {
    if (s.provider && active.id !== s.provider) {
      log("info", "candle-stream-exchange", { from: s.provider, to: active.id });
      leave(s, active.id);
      void connect();
    }
  }, () => undefined);
  if (!s.ws) {
    if (!s.retry && s.feed) void connect();
    return;
  }
  if (now - Math.max(s.lastMessageAt ?? 0, s.openedAt) > SILENT_MS) {
    s.lastError = "Silent for 30 seconds";
    drop(s);
    scheduleReconnect(s);
    return;
  }
  if (!s.connected) return;
  subscribe(s, now);
  if (s.feed?.ping && now - s.lastPingAt > PING_MS) {
    s.lastPingAt = now;
    s.ws.send(s.feed.ping);
  }
}

export type CandleStreamStats = {
  /** STREAMING, CONNECTING, or REST_ONLY on an exchange without this feed. */
  status: "STREAMING" | "CONNECTING" | "REST_ONLY" | "OFF";
  provider: string; wanted: number; subscribed: number; receiving: number; silent: string[]; messages: number; closedCandles: number; malformed: number; reconnects: number; lastMessageAt: number | null; lastError: string | null;
};

export function candleStreamStats(now = Date.now()): CandleStreamStats {
  const s = state();
  const heard = (x: string) => now - (s.pairs.get(x)?.at ?? 0) <= PAIR_SILENT_MS;
  const live = s.connected && s.lastMessageAt !== null && now - s.lastMessageAt <= SILENT_MS;
  return {
    status: disabled() || !s.started ? "OFF" : s.provider && !s.feed ? "REST_ONLY" : live ? "STREAMING" : "CONNECTING",
    provider: s.provider, wanted: s.wanted.length, subscribed: s.asked.size, receiving: s.wanted.filter(heard).length, silent: s.wanted.filter((x) => !heard(x)).slice(0, 20),
    messages: s.messages, closedCandles: s.closedCandles, malformed: s.malformed, reconnects: s.reconnects, lastMessageAt: s.lastMessageAt, lastError: s.lastError,
  };
}

/** Lets a test choose the exchange whose frames `acceptFrame` reads. */
export function followForTest(provider: string) {
  leave(state(), provider);
}
