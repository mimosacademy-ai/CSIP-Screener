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
  /** Funding endpoint's own timestamp, not the order-book timestamp. */
  fundingObservationMs?: number | null;
  receivedAtMs: number;
};

/** Depth is counted this far from the middle price, or to the end of the book we were sent. */
export const DEPTH_BAND = 0.0025;

type Level = [price: number, size: number];
export const levels = (rows: Array<[string, string]> | undefined): Level[] =>
  (Array.isArray(rows) ? rows : []).flatMap((row): Level[] => {
    if (!Array.isArray(row)) return [];
    const [p, q] = row.map(Number);
    return p > 0 && q > 0 && Number.isFinite(p) && Number.isFinite(q) && Number.isFinite(p * q) ? [[p, q]] : [];
  });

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

/**
 * V3 multi-level book reader. Preserves full depth for execution impact
 * modelling instead of collapsing the book to one 0.25% depth number.
 */
export function readBookLevels(bids: Level[], asks: Level[]) {
  const bid = bids.length ? Math.max(...bids.map((l) => l[0])) : null;
  const ask = asks.length ? Math.min(...asks.map((l) => l[0])) : null;
  if (bid === null || ask === null || ask < bid) return null;
  const mid = (bid + ask) / 2;
  const toLevels = (rows: Level[]) => rows.map(([price, size]) => ({ price, size: price * size }));
  return {
    bid, ask, mid, spreadPct: spreadPct(bid, ask),
    bids: toLevels(bids).sort((a, b) => b.price - a.price),
    asks: toLevels(asks).sort((a, b) => a.price - b.price),
    /** Notional within DEPTH_BAND on each side. */
    bidDepthUsd: bids.filter(([p]) => Math.abs(p - mid) <= mid * DEPTH_BAND).reduce((a, [p, q]) => a + p * q, 0),
    askDepthUsd: asks.filter(([p]) => Math.abs(p - mid) <= mid * DEPTH_BAND).reduce((a, [p, q]) => a + p * q, 0),
  };
}
