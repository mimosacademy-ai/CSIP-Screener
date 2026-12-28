/** Order book, spread, funding and open interest of one perpetual, all from one exchange. */
import type { FlowInput } from "@/lib/engine/score";

export type MarketFlow = FlowInput & {
  exchange: string;
  instrument: "USDT_PERPETUAL";
  symbol: string;
  bid: number | null;
  ask: number | null;
  openInterestUsd: number | null;
  /** Time on the exchange's own clock; null when it does not send one. */
  exchangeTimeMs: number | null;
  receivedAtMs: number;
};

/** Depth is counted this far from the middle price, or to the end of the book we were sent. */
export const DEPTH_BAND = 0.0025;

type Level = [price: number, size: number];
export const levels = (rows: Array<[string, string]> | undefined): Level[] =>
  (rows ?? []).map(([p, q]): Level => [Number(p), Number(q)]).filter(([p, q]) => p > 0 && q > 0);

export function spreadPct(bid: number, ask: number): number | null {
  return bid > 0 && ask >= bid ? ((ask - bid) / ((ask + bid) / 2)) * 100 : null;
}

export function readBook(bids: Level[], asks: Level[]) {
  const bid = bids.length ? Math.max(...bids.map((l) => l[0])) : null;
  const ask = asks.length ? Math.min(...asks.map((l) => l[0])) : null;
  // A crossed or one-sided book cannot be traded against, so nothing is read from it.
  if (bid === null || ask === null || ask < bid) return { bid: null, ask: null, spreadPct: null, imbalance: null, depthUsd: null };
  const mid = (bid + ask) / 2;
  const sum = (side: Level[]) => side.filter(([p]) => Math.abs(p - mid) <= mid * DEPTH_BAND).reduce((a, [p, q]) => a + p * q, 0);
  const [b, a] = [sum(bids), sum(asks)];
  return { bid, ask, spreadPct: spreadPct(bid, ask), imbalance: a + b > 0 ? (b - a) / (a + b) : null, depthUsd: Math.min(a, b) };
}

export const finite = (v: unknown): number | null => {
  const n = v === null || v === undefined || v === "" ? NaN : Number(v);
  return Number.isFinite(n) ? n : null;
};
