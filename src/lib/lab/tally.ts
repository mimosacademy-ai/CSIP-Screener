/** Results of one configuration kept by week. Small enough for hundreds of configurations, and enough to judge them by. Pure. */
import { seeded } from "@/lib/learning/patterns";

export const WEEK = 7 * 86_400_000;
/** Trades, sum of results in R after costs, wins, sum of 1 / risk% (what a change of costs would do), sum of gains, sum of losses. */
export type Cell = [n: number, r: number, wins: number, inverse: number, gain: number, loss: number];
/** Week number since 1970 to its results. */
export type Tally = Record<number, Cell>;
export type Span = { fromMs: number; toMs: number };

export function addTrade(t: Tally, at: number, r: number, riskPct: number) {
  const c = (t[Math.floor(at / WEEK)] ??= [0, 0, 0, 0, 0, 0]);
  c[0]++;
  c[1] += r;
  if (r > 0) { c[2]++; c[4] += r; } else c[5] -= r;
  c[3] += 1 / riskPct;
}
export function mergeTally(into: Tally, from: Tally): Tally {
  for (const [w, c] of Object.entries(from)) {
    const own = (into[+w] ??= [0, 0, 0, 0, 0, 0]);
    for (let k = 0; k < 6; k++) own[k] += c[k];
  }
  return into;
}
/** Whole weeks that begin inside a period. The borders of a study are weeks, so none is counted twice. */
export const cut = (t: Tally, p: Span): Tally => Object.fromEntries(Object.entries(t).filter(([w]) => +w * WEEK >= p.fromMs && +w * WEEK < p.toMs));
export const weekFloor = (ms: number) => Math.floor(ms / WEEK) * WEEK;

export type Summary = { trades: number; expectancy: number | null; winRate: number | null; profitFactor: number | null; perWeek: number; low: number | null; high: number | null; costs50: number | null; gross: number | null; /** Deepest fall of the running total from its highest point, in R, counted by week. */ fall?: number | null };
/** Trades of one week share one market, so the uncertainty is that of whole weeks: 95% range of the average. */
export function summary(t: Tally, costPct: number): Summary {
  const c = Object.values(t);
  const sum = (k: number) => c.reduce((a, x) => a + x[k], 0);
  const n = sum(0);
  const se = errorOf(t);
  const m = n ? sum(1) / n : null;
  let run = 0, top = 0, fall = 0;
  for (const w of Object.keys(t).map(Number).sort((a, b) => a - b)) { run += t[w][1]; top = Math.max(top, run); fall = Math.max(fall, top - run); }
  return {
    fall: n ? fall : null, trades: n, expectancy: m, winRate: n ? sum(2) / n : null, profitFactor: sum(5) > 0 ? sum(4) / sum(5) : null, perWeek: c.length ? n / c.length : 0,
    low: m === null || se === null ? null : m - 1.96 * se, high: m === null || se === null ? null : m + 1.96 * se,
    costs50: m === null ? null : m - (0.5 * costPct * sum(3)) / n, gross: m === null ? null : m + (costPct * sum(3)) / n,
  };
}
export const average = (t: Tally): number => { const c = Object.values(t); const n = c.reduce((a, x) => a + x[0], 0); return n ? c.reduce((a, x) => a + x[1], 0) / n : 0; };
export const count = (t: Tally): number => Object.values(t).reduce((a, x) => a + x[0], 0);

/** Standard error of the average result, from the spread between weeks. Null with under eight weeks. */
export function errorOf(t: Tally): number | null {
  const c = Object.values(t);
  if (c.length < 8) return null;
  const n = c.reduce((a, x) => a + x[0], 0), m = average(t);
  return (Math.sqrt((c.length / (c.length - 1)) * c.reduce((a, x) => a + (x[1] - m * x[0]) ** 2, 0)) / n);
}
/** What a configuration is chosen by: its average less one standard error, so that few trades or wild weeks do not win. */
export const cautious = (t: Tally): number => { const e = errorOf(t); return e === null ? -Infinity : average(t) - e; };

/** Share of resampled histories, drawn in whole weeks, in which the average is above zero, or above that of `b`. */
export function belief(a: Tally, b: Tally | null = null, rounds = 2000): number | null {
  const weeks = [...new Set([...Object.keys(a), ...Object.keys(b ?? {})])];
  if (Object.keys(a).length < 8 || (b && Object.keys(b).length < 8)) return null;
  const rnd = seeded();
  let wins = 0, valid = 0;
  for (let k = 0; k < rounds; k++) {
    let ar = 0, an = 0, br = 0, bn = 0;
    for (let i = 0; i < weeks.length; i++) {
      const w = +weeks[Math.floor(rnd() * weeks.length)];
      if (a[w]) { ar += a[w][1]; an += a[w][0]; }
      if (b?.[w]) { br += b[w][1]; bn += b[w][0]; }
    }
    if (!an || (b && !bn)) continue;
    valid++;
    if (ar / an > (b ? br / bn : 0)) wins++;
  }
  return valid ? wins / valid : null;
}

/** Order of `a` against order of `b`, from -1 to 1: does doing well in one period say anything about the next? */
export function rankCorrelation(a: number[], b: number[]): number | null {
  if (a.length < 5) return null;
  const rank = (v: number[]) => { const order = v.map((x, i) => [x, i]).sort((x, y) => x[0] - y[0]); const out: number[] = []; order.forEach(([, i], k) => (out[i] = k)); return out; };
  const [x, y] = [rank(a), rank(b)], m = (a.length - 1) / 2;
  let top = 0, dx = 0, dy = 0;
  for (let i = 0; i < a.length; i++) { top += (x[i] - m) * (y[i] - m); dx += (x[i] - m) ** 2; dy += (y[i] - m) ** 2; }
  return dx && dy ? top / Math.sqrt(dx * dy) : null;
}
