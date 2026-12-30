/**
 * What a strategy has done before in a kind of market, and whether that is worth anything for the next signal.
 * Pure. The study fills it in (study.ts), and the ranking and the cards read it.
 */
import type { SignalTimeframe } from "@/lib/config";
import type { LabState } from "./report";
import type { Observation } from "./evaluate";
import type { Span } from "./tally";

/** A pairing counts for half once it has this many trades; before that it is mostly the average of its timeframe. */
const HALF_TRUST = 300;
export const shrink = (average: number, trades: number, base: number) => base + (trades / (trades + HALF_TRUST)) * (average - base);

/** Points for each R better or worse than its timeframe, and the most it can move a signal. Set on data before the sealed period (study 7). */
export const POINTS_PER_R = 200;
export const MAX_PAST_POINTS = 8;

export type PastWorth = {
  /** For each later half year: the third of the trades with the best past minus the third with the worst, in R. */
  spreads: number[];
  /** Whether that was positive nearly every time. Only then does the past move a signal in the ranking. */
  helps: boolean;
};
const mean = (v: number[]) => v.reduce((a, b) => a + b, 0) / v.length;
const nameOf = (o: Pick<Observation, "strategy" | "regime" | "side">) => `${o.strategy}|${o.regime}|${o.side}`;

/** Order the trades of each later span by what their pairing had done before it, and see which end did better. */
export function pastWorth(list: Observation[], folds: Array<{ train: Span; test: Span }>): PastWorth {
  const done = list.filter((o): o is Observation & { r: number } => o.r !== null);
  const spreads = folds.flatMap(({ train, test }) => {
    const known = done.filter((o) => o.exit < train.toMs), later = done.filter((o) => o.at >= test.fromMs && o.at < test.toMs);
    if (known.length < 300 || later.length < 90) return [];
    const base = mean(known.map((o) => o.r)), by = new Map<string, number[]>();
    for (const o of known) by.set(nameOf(o), [...(by.get(nameOf(o)) ?? []), o.r]);
    const guess = new Map([...by].map(([k, v]) => [k, shrink(mean(v), v.length, base)]));
    const ranked = later.map((o) => ({ r: o.r, g: guess.get(nameOf(o)) ?? base })).sort((a, b) => a.g - b.g);
    const third = Math.floor(ranked.length / 3);
    return [Number((mean(ranked.slice(-third).map((x) => x.r)) - mean(ranked.slice(0, third).map((x) => x.r))).toFixed(4))];
  });
  return { spreads, helps: spreads.length >= 4 && spreads.filter((s) => s > 0).length >= spreads.length - 1 && mean(spreads) >= 0.02 };
}

type Frame = { base: number; trades: number; helps: boolean; by: Map<string, { trades: number; average: number }>; regimes: Map<string, number>; verdict: string };
export type PastBook = Partial<Record<SignalTimeframe, Frame>>;
export function pastBook(state: LabState): PastBook {
  const book: PastBook = {};
  for (const { tf, result: s } of state.runs) {
    const base = s.before.running.expectancy;
    if (base === null) continue;
    book[tf] = { base, trades: s.before.running.trades, helps: s.past?.helps ?? false, verdict: s.verdict, by: new Map(s.cells.map(([name, trades, average]) => [name, { trades, average }])), regimes: new Map((s.diagnosis.groups.regime ?? []).flatMap((g) => (g.expectancy === null ? [] : [[g.name, g.expectancy]]))) };
  }
  return book;
}

export type PastView = {
  /** This strategy in this kind of market: how many past trades, and their average pulled towards the timeframe's. */
  trades: number; average: number;
  /** All signals of the timeframe, and those in this kind of market. */
  base: number; baseTrades: number; regime: number | null;
  /** Points in the ranking; zero where the past did not tell the future apart. */
  points: number; helps: boolean;
};
export function pastOf(book: PastBook, tf: string, o: Pick<Observation, "strategy" | "regime" | "side">): PastView | null {
  const f = book[tf as SignalTimeframe];
  if (!f) return null;
  const mine = f.by.get(nameOf(o)), average = mine ? shrink(mine.average, mine.trades, f.base) : f.base;
  const points = f.helps ? Math.max(-MAX_PAST_POINTS, Math.min(MAX_PAST_POINTS, (average - f.base) * POINTS_PER_R)) : 0;
  return { trades: mine?.trades ?? 0, average: Number(average.toFixed(3)), base: Number(f.base.toFixed(3)), baseTrades: f.trades, regime: f.regimes.get(o.regime) ?? null, points: Number(points.toFixed(1)), helps: f.helps };
}
