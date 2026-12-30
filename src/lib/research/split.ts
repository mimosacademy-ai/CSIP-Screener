/**
 * Older candles to search on, newer ones to choose on, the newest to judge on once. The last part is worth
 * something only while nothing has been chosen with it, so it cannot be read without leaving a record.
 */
import type { T } from "./stats";

export const SHARES = { train: 0.6, validation: 0.2, final: 0.2 } as const;
export type Period = { fromMs: number; toMs: number };
export type Split = { train: Period; validation: Period; final: Period };

export function splitPeriod(fromMs: number, toMs: number): Split {
  const at = (share: number) => Math.round(fromMs + (toMs - fromMs) * share);
  const [a, b] = [at(SHARES.train), at(SHARES.train + SHARES.validation)];
  return { train: { fromMs, toMs: a }, validation: { fromMs: a, toMs: b }, final: { fromMs: b, toMs } };
}

/** Trades that began and ended inside a period. One that crosses the border belongs to neither side. */
export const within = (list: T[], p: Period): T[] => list.filter((t) => t.at >= p.fromMs && t.exit < p.toMs);

/** How sure a result must be when `looks` candidates were judged on the same data: ten looks need ten times the proof. */
export const requiredBelief = (looks: number): number => 1 - 0.05 / Math.max(1, looks);
