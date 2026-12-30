/** Candles of one pair for one stretch of a study, with enough before it to warm every indicator up. */
import { archiveCandles, monthStart, nextMonth } from "./archive";
import type { PairHistory } from "./evaluate";

const DAY = 86_400_000;
/** The long EMA on H4 and the daily chart need the most. */
const BEFORE = { m15: 120 * DAY, daily: 520 * DAY };
/** Room for the last trade to end: 200 candles of H4. */
const AFTER = 35 * DAY;

export type Unit = { cache: string; symbol: string; months: string[]; endMs: number };

export async function loadPair(u: Unit): Promise<PairHistory | null> {
  const from = monthStart(u.months[0]), to = Math.min(u.endMs, monthStart(nextMonth(u.months[u.months.length - 1])) + AFTER);
  const [m15, daily] = [await archiveCandles(u.cache, u.symbol, "15m", from - BEFORE.m15, to), await archiveCandles(u.cache, u.symbol, "1d", from - BEFORE.daily, to)];
  return m15.length < 300 ? null : { symbol: u.symbol, m15, daily, member: u.months.map((m) => [monthStart(m), monthStart(nextMonth(m))]) };
}

/** A pair that comes and goes is read in pieces, so that years in which nobody traded it are not loaded. */
export function unitsOf(cache: string, universe: Record<string, string[]>, endMs: number): Unit[] {
  const by = new Map<string, string[]>();
  for (const m of Object.keys(universe).sort()) for (const s of universe[m]) (by.get(s) ?? by.set(s, []).get(s))?.push(m);
  const units: Unit[] = [];
  for (const [symbol, months] of by) {
    let run: string[] = [];
    for (const m of months) {
      // Pieces of a year keep the workers evenly busy.
      if (run.length && (monthStart(m) - monthStart(run[run.length - 1]) > 100 * DAY || run.length >= 12)) { units.push({ cache, symbol, months: run, endMs }); run = []; }
      run.push(m);
    }
    if (run.length) units.push({ cache, symbol, months: run, endMs });
  }
  return units.sort((a, b) => b.months.length - a.months.length);
}
