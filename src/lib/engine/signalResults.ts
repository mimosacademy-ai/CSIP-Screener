/**
 * How all signals of the system did, taken by nobody in particular: the graded ones of the board (signal_ledger) and the
 * ones the strict strategy published (signals). The paper account plays no part in it.
 */
import { sql } from "drizzle-orm";
import { db } from "@/db";
import { sharedAnswer } from "@/lib/answers";
import { SIGNAL_TIMEFRAMES, type Timeframe } from "@/lib/config";
import { wilson } from "./replay";

/** Counts that can be added up over any grouping. */
export type Cell = { found: number; ended: number; wins: number; tp1: number; unfilled: number; unknown: number; late: number; sumR: number; upR: number; downR: number };
export type Slice = Cell & { tf: string; direction: string; grade: string; strategy: string };
export type Stats = Cell & {
  running: number;
  winRate: number | null;
  range: [number, number] | null;
  averageR: number | null;
  profitFactor: number | null;
  tp1Rate: number | null;
  /** Win rate at which wins and losses of this size cancel out. */
  breakEven: number | null;
};
/** The grade given to signals of the strict strategy, which has its own ratings. */
export const STRICT = "STRICT";
/** Under this many ended signals a win rate is mostly luck. */
export const MIN_ENDED = 100;
export const PERIODS = [7, 30, 0] as const;

const KEYS = ["found", "ended", "wins", "tp1", "unfilled", "unknown", "late", "sumR", "upR", "downR"] as const;

export function statsOf(cells: Cell[]): Stats {
  const c = Object.fromEntries(KEYS.map((k) => [k, cells.reduce((a, x) => a + x[k], 0)])) as Cell;
  const losses = c.ended - c.wins;
  const range = c.ended ? wilson(c.wins, c.ended) : null;
  const win = c.wins ? c.upR / c.wins : null;
  const loss = losses ? c.downR / losses : null;
  return {
    ...c, running: c.found - c.ended - c.unfilled - c.unknown,
    winRate: c.ended ? c.wins / c.ended : null, range: range && [range[0] / 100, range[1] / 100], averageR: c.ended ? c.sumR / c.ended : null,
    profitFactor: c.downR > 0 ? c.upR / c.downR : null, tp1Rate: c.ended ? c.tp1 / c.ended : null,
    breakEven: win !== null && loss !== null && win + loss > 0 ? loss / (win + loss) : null,
  };
}

export function groupBy<T extends Cell>(cells: T[], key: (c: T) => string): Array<{ key: string } & Stats> {
  return [...new Set(cells.map(key))].map((k) => ({ key: k, ...statsOf(cells.filter((c) => key(c) === k)) })).sort((a, b) => b.ended - a.ended || b.found - a.found);
}

/** Deepest fall of a running total. */
export function deepestFall(values: number[]): number {
  let total = 0, peak = 0, fall = 0;
  for (const v of values) {
    total += v;
    peak = Math.max(peak, total);
    fall = Math.max(fall, peak - total);
  }
  return fall;
}

/** Nobody can say how these ended: their candles were never read again, long after the longest holding time. */
const LOST_MS = 2 * 86_400_000;

/** Both kinds in one shape. A setup that is in both is counted once, as the published signal. */
const all = (now: number) => sql`
  with s as (
    select signal_id as id, symbol, entry_tf as tf, direction, ${STRICT}::text as grade, ${STRICT}::text as strategy, coalesce(confirmed_at, detected_at) as at, exit_at as ended_at, entry_status as status,
      realized_r as r, tp1_hit_at is not null as tp1, false as late, false as lost, coalesce(entry_price, trigger_price) as entry, stop_loss as stop, exchange
    from signals
  ), o as (
    select id, symbol, tf, direction, grade, strategy, confirmed_at as at, closed_at as ended_at, status, r, tp_hit > 0 as tp1, late,
      closed_at is null and (plan->>'entryExpiresMs')::float8 + (plan->>'maxHoldMs')::float8 + ${LOST_MS} < ${now} as lost,
      coalesce((state->>'fill')::float8, (plan->>'entry')::float8) as entry, (plan->>'stop')::float8 as stop, exchange
    from signal_ledger
  ), every as (
    select * from s union all
    select * from o where not exists (select 1 from s where s.symbol = o.symbol and s.tf = o.tf and s.direction = o.direction and s.at = o.at)
  )`;
const cell = sql`
  count(*)::int as found, count(r)::int as ended, (count(*) filter (where r > 0))::int as wins, (count(*) filter (where r is not null and tp1))::int as tp1,
  (count(*) filter (where r is null and status in ('EXPIRED', 'INVALIDATED', 'MISSED_ENTRY', 'CANCELLED')))::int as unfilled, (count(*) filter (where lost))::int as unknown, (count(*) filter (where late))::int as late,
  coalesce(sum(r), 0)::float8 as "sumR", coalesce(sum(r) filter (where r > 0), 0)::float8 as "upR", coalesce(-sum(r) filter (where r <= 0), 0)::float8 as "downR"`;

export type ResultFilter = { tf: Timeframe | null; days: number };
/** Only known values reach the database; anything else means everything. */
export const readFilter = (q: URLSearchParams): ResultFilter => ({
  tf: SIGNAL_TIMEFRAMES.find((t) => t === q.get("tf")) ?? null,
  days: PERIODS.find((d) => String(d) === q.get("days")) ?? 0,
});

async function read({ tf, days }: ResultFilter) {
  const now = Date.now();
  const where = sql`where at >= ${new Date(days ? now - days * 86_400_000 : 0).toISOString()}::timestamptz ${tf ? sql`and tf = ${tf}` : sql``}`;
  const ask = async <T>(q: ReturnType<typeof sql>) => (await db.execute(sql`${all(now)} ${q}`)).rows as T[];
  const [slices, pairs, daily, recent, first] = await Promise.all([
    ask<Slice>(sql`select tf, direction, grade, strategy, ${cell} from every ${where} group by tf, direction, grade, strategy`),
    ask<Cell & { symbol: string }>(sql`select symbol, ${cell} from every ${where} group by symbol having count(r) > 0 order by count(r) desc, symbol limit 12`),
    ask<{ day: string; r: number; n: number }>(sql`select to_char(ended_at at time zone 'UTC', 'YYYY-MM-DD') as day, sum(r)::float8 as r, count(*)::int as n from every ${where} and r is not null and ended_at is not null group by 1 order by 1`),
    ask<{ id: string; symbol: string; tf: string; direction: string; grade: string; exchange: string; endedAt: string; entry: number; stop: number; status: string; r: number }>(
      sql`select id, symbol, tf, direction, grade, exchange, (extract(epoch from ended_at) * 1000)::float8 as "endedAt", entry, stop, status, r from every ${where} and r is not null and ended_at is not null order by ended_at desc, id limit 30`),
    ask<{ at: number | null }>(sql`select (extract(epoch from min(at)) * 1000)::float8 as at from every`),
  ]);
  return {
    filter: { tf, days }, at: now, since: first[0]?.at ?? null, minEnded: MIN_ENDED,
    total: statsOf(slices), deepestFall: deepestFall(daily.map((d) => d.r)), daily,
    byTimeframe: groupBy(slices, (c) => c.tf), byGrade: groupBy(slices, (c) => c.grade), byDirection: groupBy(slices, (c) => c.direction), byStrategy: groupBy(slices, (c) => c.strategy),
    byPair: pairs.map(({ symbol, ...c }) => ({ key: symbol, ...statsOf([c]) })), recent,
  };
}
export type SignalResults = Awaited<ReturnType<typeof read>>;
export const signalResults = (f: ResultFilter): Promise<SignalResults> => sharedAnswer(`signal-results:${f.tf}:${f.days}`, () => read(f));
