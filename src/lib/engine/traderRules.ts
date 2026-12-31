/**
 * What the simulated account of Trader Faez takes and leaves. Pure: the live account (trader.ts) and the test on years
 * of history decide with this same code.
 */
import type { AppSettings, Direction } from "@/lib/config";

export type TraderRules = AppSettings["trader"];
/** In the order they are asked. A signal is left for the first one that applies. */
export const REASONS = ["LATE", "SMALL_TARGET", "NO_PRICE", "MOVED", "DAY_LIMIT", "SAME_PAIR", "FULL"] as const;
export type Reason = (typeof REASONS)[number];

export type Offer = {
  id: string; symbol: string; tf: string; score: number;
  /** From the close of the signal candle to now. */
  delayMs: number;
  /** Distance to the first target as a multiple of the cost of the whole trade. */
  targetCosts: number;
  /** Where the live price stands: unknown, still able to enter, or gone past the entry zone or the stop. */
  price: "NONE" | "GOOD" | "GONE";
};
export type Book = {
  /** Pairs with a waiting or open trade. */
  pairs: string[];
  /** Balance at the start of the UTC day, and what trades that ended since then made. */
  dayStart: number; dayNet: number;
};

export const DAY_MS = 86_400_000;
export const utcDay = (now: number) => Math.floor(now / DAY_MS) * DAY_MS;
/** Four losses of half a percent are two percent, whatever the last decimal of the sum says. */
export const dayLimitHit = (b: Pick<Book, "dayStart" | "dayNet">, r: TraderRules) => b.dayStart <= 0 || -b.dayNet >= (b.dayStart * r.dailyLossPct) / 100 - 1e-6;

export function refuse(o: Offer, b: Book, r: TraderRules): Reason | null {
  if (o.delayMs > r.maxDelayMinutes * 60_000) return "LATE";
  if (o.targetCosts < r.minTargetCosts) return "SMALL_TARGET";
  if (o.price === "NONE") return "NO_PRICE";
  if (o.price === "GONE") return "MOVED";
  if (dayLimitHit(b, r)) return "DAY_LIMIT";
  if (b.pairs.includes(o.symbol)) return "SAME_PAIR";
  return b.pairs.length >= r.maxOpen ? "FULL" : null;
}

const LONGER: Record<string, number> = { "4h": 2, "1h": 1 };
/** Highest score first. On a tie the longer timeframe, whose costs weigh less. */
export const byChoice = (a: Pick<Offer, "score" | "tf" | "id">, b: Pick<Offer, "score" | "tf" | "id">) => b.score - a.score || (LONGER[b.tf] ?? 0) - (LONGER[a.tf] ?? 0) || (a.id < b.id ? -1 : 1);

/** One after the other, so that the first one taken fills a place for the next. */
export function choose(offers: Offer[], book: Book, r: TraderRules): Map<string, Reason | null> {
  const pairs = [...book.pairs];
  const out = new Map<string, Reason | null>();
  for (const o of [...offers].sort(byChoice)) {
    const why = refuse(o, { ...book, pairs }, r);
    if (!why) pairs.push(o.symbol);
    out.set(o.id, why);
  }
  return out;
}

export const targetCosts = (entry: number, tp1: number, costPct: number) => (costPct > 0 ? ((Math.abs(tp1 - entry) / entry) * 100) / costPct : Infinity);

/** `at` is the price paid now when it already trades in the zone; without it the order waits for the entry. */
export function standing(plan: { direction: Direction; zoneLow: number; zoneHigh: number; stop: number }, price: number | null): { price: Offer["price"]; at: number | null } {
  if (price === null) return { price: "NONE", at: null };
  const long = plan.direction === "LONG";
  if (long ? price > plan.zoneHigh || price <= plan.stop : price < plan.zoneLow || price >= plan.stop) return { price: "GONE", at: null };
  return { price: "GOOD", at: price >= plan.zoneLow && price <= plan.zoneHigh ? price : null };
}
