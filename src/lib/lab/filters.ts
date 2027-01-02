/**
 * Study 13: does funding or order flow at the time of a signal tell the good signals from the bad? Readings use only what
 * had ended by then. Pure; it changes nothing and no rule reads it.
 */
import { against, type Result, type Row } from "./baseline";
import { addTrade, belief, errorOf, type Tally } from "./tally";

const DAY = 86_400_000;
export const READINGS = ["FUND_1D", "FUND_7D", "FLOW_1D", "FLOW_7D", "FLOW_SHIFT"] as const;
export type Reading = (typeof READINGS)[number];
/** Signed with the trade: above zero the trade pays funding, or takers were buying its way. */
export type Readings = Record<Reading, number | null>;
/** `real` is the result with the funding that was really paid, in R. */
export type SignalRow = Row & { real: number | null; readings: Readings };

export type Flow = { openTimeMs: number; turnover: number; takerBuy: number };
/** Share of volume that takers bought in the window before `at`, -1 to 1. Null when over a fifth of its candles are missing. */
export function flowOf(rows: Flow[], stepMs: number): (at: number, windowMs: number) => number | null {
  const all = [0], bought = [0];
  rows.forEach((c, i) => { all.push(all[i] + c.turnover); bought.push(bought[i] + c.takerBuy); });
  const first = (ms: number) => { let a = 0, b = rows.length; while (a < b) { const m = (a + b) >> 1; if (rows[m].openTimeMs < ms) a = m + 1; else b = m; } return a; };
  return (at, windowMs) => {
    // A candle counts once it has ended, so the last one opens a step before the signal.
    const a = first(at - windowMs), b = first(at - stepMs + 1), v = all[b] - all[a];
    return (b - a) * stepMs < 0.8 * windowMs || !(v > 0) ? null : (2 * (bought[b] - bought[a])) / v - 1;
  };
}
/** Funding paid by a long in the window before `at`, in percent. Null unless the record reaches back beyond the window and up to the signal. */
export function fundingOf(rows: Array<{ atMs: number; rate: number }>): (at: number, windowMs: number) => number | null {
  return (at, windowMs) => {
    let sum = 0, last = -Infinity, before = false;
    for (const f of rows) {
      if (f.atMs > at) break;
      last = f.atMs;
      if (f.atMs <= at - windowMs) before = true; else sum += f.rate * 100;
    }
    return before && at - last <= 9 * 3_600_000 ? sum : null;
  };
}
export function readingsAt(at: number, long: boolean, flow: ReturnType<typeof flowOf>, funding: ReturnType<typeof fundingOf>): Readings {
  const s = long ? 1 : -1, [f1, f7, o1, o7] = [funding(at, DAY), funding(at, 7 * DAY), flow(at, DAY), flow(at, 7 * DAY)];
  const signed = (x: number | null) => (x === null ? null : s * x);
  return { FUND_1D: signed(f1), FUND_7D: signed(f7), FLOW_1D: signed(o1), FLOW_7D: signed(o7), FLOW_SHIFT: o1 === null || o7 === null ? null : s * (o1 - o7) };
}

export type Side = { trades: number; net: number; low: number | null; high: number | null };
export type Trial = {
  reading: Reading; keep: "HIGH" | "LOW"; limit: number;
  design: { kept: Side; refused: Side; ahead: number | null };
  /** Null while the design period gave no reason to look. */
  check: null | { need: number; kept: Side; refused: Side; ahead: number | null; trendless: Result | null; otherTimes: Result | null; informs: boolean; pays: boolean };
};
const tallyOf = (l: SignalRow[]) => { const t: Tally = {}; for (const x of l) addTrade(t, x.at, x.real as number, 1); return t; };
function sideOf(l: SignalRow[]): Side {
  const net = l.reduce((a, x) => a + (x.real as number), 0) / (l.length || 1), e = errorOf(tallyOf(l));
  return { trades: l.length, net, low: e === null ? null : net - 1.96 * e, high: e === null ? null : net + 1.96 * e };
}

/** Every filter on the design period; on the later one only those that earned it there. */
export function judgeFilters(rows: SignalRow[], splitMs: number): Trial[] {
  const split = (l: SignalRow[], t: Pick<Trial, "reading" | "keep" | "limit">) => {
    const kept: SignalRow[] = [], refused: SignalRow[] = [];
    for (const x of l) { const v = x.readings[t.reading] as number; ((t.keep === "HIGH" ? v >= t.limit : v <= t.limit) ? kept : refused).push(x); }
    return { kept, refused };
  };
  const known = (reading: Reading, l: SignalRow[]) => l.filter((x) => x.real !== null && x.readings[reading] !== null);
  // A trade still open at the split was decided by the later period and belongs to neither.
  const early = rows.filter((x) => x.at < splitMs && x.exit < splitMs), late = rows.filter((x) => x.at >= splitMs);
  const trials = READINGS.flatMap((reading) => {
    const l = known(reading, early), order = l.map((x) => x.readings[reading] as number).sort((a, b) => a - b);
    if (order.length < 300) return [];
    return (["HIGH", "LOW"] as const).map((keep): Trial => {
      const t = { reading, keep, limit: order[Math.floor(order.length * (keep === "HIGH" ? 2 / 3 : 1 / 3))] }, { kept, refused } = split(l, t);
      return { ...t, design: { kept: sideOf(kept), refused: sideOf(refused), ahead: belief(tallyOf(kept), tallyOf(refused), 10_000) }, check: null };
    });
  });
  return trials.map((t) => {
    if ((t.design.ahead ?? 0) < 0.95) return t;
    const { kept, refused } = split(known(t.reading, late), t);
    return { ...t, check: { need: 1, kept: sideOf(kept), refused: sideOf(refused), ahead: belief(tallyOf(kept), tallyOf(refused), 10_000), trendless: against(kept, "trendless", 0), otherTimes: against(kept, "otherTimes", 0), informs: false, pays: false } };
  });
}
/** The level depends on how many filters were carried over on all timeframes together. */
export function decide(trials: Trial[]): Trial[] {
  const n = trials.filter((t) => t.check).length, need = 1 - 0.05 / (n || 1);
  return trials.map((t) => (t.check ? { ...t, check: { ...t.check, need, informs: [t.check.ahead, t.check.trendless?.ahead, t.check.otherTimes?.ahead].every((a) => (a ?? 0) >= need), pays: (t.check.kept.low ?? -1) > 0 } } : t));
}
