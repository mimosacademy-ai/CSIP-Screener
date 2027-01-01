/**
 * How each exchange sends 15-minute candles over a socket, and how larger candles follow from them. Pure.
 *
 * One stream per pair is enough: on these exchanges an hour is exactly its four quarters, and the same holds
 * for four hours and a UTC day. Subscribing to every timeframe would send each trade four times.
 */
import { TF_MS, type Timeframe } from "@/lib/config";
import type { Candle } from "@/lib/providers/types";
import { soundUtcCandle } from "@/lib/providers/linearIntegrity";

export const BASE_TF = "15m" as const;
const STEP = TF_MS[BASE_TF];

export type CandleUpdate = { symbol: string; candle: Candle; closed: boolean };
export type CandleFeed = {
  url: string;
  topic: (symbol: string) => string;
  message: (op: "subscribe" | "unsubscribe", topics: string[]) => unknown;
  /** Pairs are spread over at most this many messages. One wrong name can refuse the whole message it is in. */
  maxMessages: number;
  /** The most streams one connection may carry, by the exchange's own documentation. */
  maxStreams: number;
  /** Sent every 20 seconds, where the exchange expects the client to ask. */
  ping?: string;
  read: (text: string) => CandleUpdate[];
};

const make = (openTimeMs: number, o: unknown, h: unknown, l: unknown, c: unknown, volume: unknown, turnover: unknown): Candle => ({
  openTimeMs, closeTimeMs: openTimeMs + STEP - 1, open: Number(o), high: Number(h), low: Number(l), close: Number(c), volume: Number(volume), turnover: Number(turnover),
});

type BinanceKline = { data?: { e?: string; s: string; k: { t: number; i: string; o: string; h: string; l: string; c: string; v: string; q: string; x: boolean } } };
type BybitKline = { topic?: string; data?: Array<{ start: number; interval: string; open: string; high: string; low: string; close: string; volume: string; turnover: string; confirm: boolean }> };
type OkxCandle = { event?: string; arg?: { channel: string; instId: string }; data?: string[][] };

let requestId = 0;
export const CANDLE_FEEDS: Record<string, CandleFeed> = {
  // 1,024 streams a connection and 10 incoming messages a second.
  BINANCE: {
    url: process.env.BINANCE_CANDLE_WS_URL ?? "wss://fstream.binance.com/market/stream",
    topic: (s) => `${s.toLowerCase()}@kline_15m`,
    message: (op, params) => ({ method: op.toUpperCase(), params, id: ++requestId }),
    maxMessages: 2,
    maxStreams: 1024,
    read: (text) => {
      const d = (JSON.parse(text) as BinanceKline).data;
      if (d?.e !== "kline" || d.k?.i !== BASE_TF || typeof d.k.x !== "boolean") return [];
      return [{ symbol: d.s, candle: make(d.k.t, d.k.o, d.k.h, d.k.l, d.k.c, d.k.v, d.k.q), closed: d.k.x }];
    },
  },
  // 21,000 characters of topics a connection, which is about 1,000 pairs.
  BYBIT: {
    url: process.env.BYBIT_WS_URL ?? "wss://stream.bybit.com/v5/public/linear",
    topic: (s) => `kline.15.${s}`,
    message: (op, args) => ({ op, args }),
    maxMessages: 400,
    maxStreams: 900,
    ping: '{"op":"ping"}',
    read: (text) => {
      const m = JSON.parse(text) as BybitKline;
      if (!m.topic?.startsWith("kline.15.")) return [];
      const symbol = m.topic.slice("kline.15.".length);
      return (m.data ?? []).filter((d) => d.interval === "15" && typeof d.confirm === "boolean")
        .map((d) => ({ symbol, candle: make(d.start, d.open, d.high, d.low, d.close, d.volume, d.turnover), closed: d.confirm }));
    },
  },
  // 480 subscription requests an hour and 64 KB each. Candles have their own address.
  OKX: {
    url: process.env.OKX_CANDLE_WS_URL ?? "wss://ws.okx.com:443/ws/v5/business",
    topic: (s) => `${s.replace(/USDT$/, "")}-USDT-SWAP`,
    message: (op, ids) => ({ op, args: ids.map((instId) => ({ channel: "candle15m", instId })) }),
    maxMessages: 60,
    maxStreams: 1000,
    ping: "ping",
    read: (text) => {
      if (text === "pong") return [];
      const m = JSON.parse(text) as OkxCandle;
      if (m.event || m.arg?.channel !== "candle15m") return [];
      const symbol = `${m.arg.instId.replace(/-USDT-SWAP$/, "")}USDT`;
      // [open time, open, high, low, close, contracts, coins, USDT, closed]
      return (m.data ?? []).map((r) => ({ symbol, candle: make(Number(r[0]), r[1], r[2], r[3], r[4], r[6], r[7]), closed: r[8] === "1" }));
    },
  },
};

/** The same checks a candle from REST goes through. */
export const soundCandle = (c: Candle): boolean => soundUtcCandle(c, BASE_TF);

/** Sums of prices like 0.1 and 0.2 carry noise that REST does not have. */
const clean = (v: number) => Number(v.toPrecision(14));

/** One larger candle from the quarters inside it, or null when one of them is missing. */
export function combine(quarter: (openMs: number) => Candle | undefined, tf: Timeframe, openMs: number): Candle | null {
  const step = TF_MS[tf];
  if (step < STEP || step % STEP !== 0) return null;
  const first = quarter(openMs);
  if (!first) return null;
  if (step === STEP) return first;
  const out = { ...first, closeTimeMs: openMs + step - 1 };
  for (let t = openMs + STEP; t < openMs + step; t += STEP) {
    const q = quarter(t);
    if (!q) return null;
    out.high = Math.max(out.high, q.high);
    out.low = Math.min(out.low, q.low);
    out.close = q.close;
    out.volume += q.volume;
    out.turnover += q.turnover;
  }
  return { ...out, volume: clean(out.volume), turnover: clean(out.turnover) };
}

/** Every candle of one timeframe that opens from `from` to `to`, or null when any is missing. */
export function combineRange(quarter: (openMs: number) => Candle | undefined, tf: Timeframe, from: number, to: number): Candle[] | null {
  const out: Candle[] = [];
  for (let t = from; t <= to; t += TF_MS[tf]) {
    const c = combine(quarter, tf, t);
    if (!c) return null;
    out.push(c);
  }
  return out;
}
