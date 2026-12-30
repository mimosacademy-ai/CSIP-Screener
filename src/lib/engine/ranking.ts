/**
 * One order for the opportunities of every timeframe. Pure, and used by the server and the page.
 *
 * The score has been put on one scale already (opportunity.ts, fairScore), so nothing here looks at the timeframe:
 * H4 gets no bonus for being H4, and M15 none for being many. A ranking says which evidence is the most complete.
 * It does not say which one will win.
 */
import type { Direction, Timeframe } from "@/lib/config";
import type { Grade } from "./opportunity";

export type OpportunityStatus = "WATCHING" | "READY" | "TRIGGERED" | "EXPIRED" | "INVALIDATED" | "CLOSED";
/** An entry that is still ahead, one that has been made, one that has ended. */
export const STAGE: Record<OpportunityStatus, number> = { READY: 0, WATCHING: 0, TRIGGERED: 1, CLOSED: 2, INVALIDATED: 2, EXPIRED: 2 };

/** Points taken off by the time the entry window closes, and off one that no closed candle has confirmed. */
export const AGE_POINTS = 10;
export const UNCONFIRMED_POINTS = 5;
/**
 * Points for what the other timeframes say about the same pair. On M15 and H1, signals the others agreed with did better than
 * those they opposed, by 0.04R to 0.11R in both halves of 2026 that were searched. On H4 they did not, so there it is only shown.
 * In the sealed quarter after that it held on H1 and not on M15, so it stays small (study 6).
 */
export const AGREEMENT_POINTS = 5;
const LISTENS: Timeframe[] = ["15m", "1h"];
/** 1 when the others only agree, -1 when they only oppose, 0 when they are silent, divided or do not count here. */
export function leaning(r: { tf: Timeframe; direction: Direction }, near: Neighbour[]): -1 | 0 | 1 {
  if (!LISTENS.includes(r.tf) || !near.length) return 0;
  const same = near.some((x) => x.direction === r.direction), other = near.some((x) => x.direction !== r.direction);
  return same === other ? 0 : same ? 1 : -1;
}
export const rankScore = (r: { score: number; status: OpportunityStatus; used: number; lean: number; past?: { points: number } | null }): number =>
  Math.round((r.score - AGE_POINTS * r.used - (r.status === "WATCHING" ? UNCONFIRMED_POINTS : 0) + AGREEMENT_POINTS * r.lean + (r.past?.points ?? 0)) * 10) / 10;

type Rankable = { status: OpportunityStatus; rankScore: number; at: number; id?: string };
/** Those that can still be acted on first: there are many more that already entered, and they would hide them. Then by points, then the newest. */
export const byRank = (a: Rankable, b: Rankable) => STAGE[a.status] - STAGE[b.status] || b.rankScore - a.rankScore || b.at - a.at;

export const SORTS = ["RANK", "SCORE", "NEWEST", "15m", "1h", "4h", "RR"] as const;
export type Sort = (typeof SORTS)[number];
type Sortable = Rankable & { score: number; tf: Timeframe; netRr: number };
/** Every order but the newest and the highest score keeps the ranking inside equal places. */
export function sorter(sort: Sort): (a: Sortable, b: Sortable) => number {
  if (sort === "RANK") return byRank;
  if (sort === "SCORE") return (a, b) => STAGE[a.status] - STAGE[b.status] || b.score - a.score || byRank(a, b);
  if (sort === "NEWEST") return (a, b) => STAGE[a.status] - STAGE[b.status] || b.at - a.at || byRank(a, b);
  if (sort === "RR") return (a, b) => STAGE[a.status] - STAGE[b.status] || b.netRr - a.netRr || byRank(a, b);
  return (a, b) => Number(STAGE[a.status] === 2) - Number(STAGE[b.status] === 2) || Number(b.tf === sort) - Number(a.tf === sort) || byRank(a, b);
}

export type Neighbour = { tf: Timeframe; direction: Direction; grade: Grade };
type Placed = { id: string; symbol: string; exchange: string; tf: Timeframe; direction: Direction; grade: Grade; status: OpportunityStatus };
/** What the other timeframes say about the same pair right now, best grade of each side. Only confirmed ones count. They are shown apart and never merged. */
export function neighboursOf<T extends Placed>(all: T[]): (r: T) => Neighbour[] {
  const pairs = new Map<string, T[]>();
  for (const r of all) if (r.status === "READY" || r.status === "TRIGGERED") pairs.set(`${r.exchange}:${r.symbol}`, [...(pairs.get(`${r.exchange}:${r.symbol}`) ?? []), r]);
  return (r) => {
    const best = new Map<string, Neighbour>();
    if (STAGE[r.status] === 2) return [];
    for (const { tf, direction, grade } of pairs.get(`${r.exchange}:${r.symbol}`) ?? []) {
      const key = `${tf}:${direction}`;
      if (tf !== r.tf && (best.get(key)?.grade ?? "D") > grade) best.set(key, { tf, direction, grade });
    }
    return [...best.values()];
  };
}
