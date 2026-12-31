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
export type Cell = { found: number; ended: number; wins: number; tp1: number; unfilled: number; unknown: number; late: number; sumR: number; upR: number; downR: number; /** Sum of squared results, for the uncertainty of the average. */ sqR: number; /** Hours held, of those that ended. */ hours: number };
/** Under this many ended signals a figure is shown but nothing should be concluded from it. */
export const FEW = 30;
export type Stats = Cell & {
  running: number;
  winRate: number | null;
  range: [number, number] | null;
  averageR: number | null;
  /** 95% range of the average, as if signals were independent. They often are not, so the true range is wider. */
  averageRange: [number, number] | null;
  averageWin: number | null;
  averageLoss: number | null;
  averageHours: number | null;
  profitFactor: number | null;
  /** NONE, FEW (under 30), SMALL (under 100) or ENOUGH. */
  sample: "NONE" | "FEW" | "SMALL" | "ENOUGH";
  tp1Rate: number | null;
  /** Win rate at which wins and losses of this size cancel out. */
  breakEven: number | null;
};
/** The grade given to signals of the strict strategy, which has its own ratings. */
export const STRICT = "STRICT";
/** Under this many ended signals a win rate is mostly luck. */
export const MIN_ENDED = 100;
export const PERIODS = [7, 30, 0] as const;

const KEYS = ["found", "ended", "wins", "tp1", "unfilled", "unknown", "late", "sumR", "upR", "downR", "sqR", "hours"] as const;

export function statsOf(cells: Cell[]): Stats {
  const c = Object.fromEntries(KEYS.map((k) => [k, cells.reduce((a, x) => a + x[k], 0)])) as Cell;
  const losses = c.ended - c.wins;
  const range = c.ended ? wilson(c.wins, c.ended) : null;
  const win = c.wins ? c.upR / c.wins : null;
  const loss = losses ? c.downR / losses : null;
  const mean = c.ended ? c.sumR / c.ended : null;
  const half = mean !== null && c.ended > 1 ? 1.96 * Math.sqrt(Math.max(0, c.sqR / c.ended - mean * mean) / (c.ended - 1)) : null;
  return {
    ...c, running: c.found - c.ended - c.unfilled - c.unknown,
    winRate: c.ended ? c.wins / c.ended : null, range: range && [range[0] / 100, range[1] / 100], averageR: mean, averageRange: mean !== null && half !== null ? [mean - half, mean + half] : null, averageWin: win, averageLoss: loss === null ? null : -loss, averageHours: c.ended ? c.hours / c.ended : null,
    sample: !c.ended ? "NONE" : c.ended < FEW ? "FEW" : c.ended < MIN_ENDED ? "SMALL" : "ENOUGH",
    profitFactor: c.downR > 0 ? c.upR / c.downR : null, tp1Rate: c.ended ? c.tp1 / c.ended : null,
    breakEven: win !== null && loss !== null && win + loss > 0 ? loss / (win + loss) : null,
  };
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

/** Losses in a row: the worst there has been, and how many there are now. `wins` is oldest first. */
export function streaks(wins: boolean[]): { worst: number; now: number } {
  let now = 0, worst = 0;
  for (const w of wins) { now = w ? 0 : now + 1; worst = Math.max(worst, now); }
  return { worst, now };
}
/** Does it do the same week after week? Share of weeks above zero, and how far the weekly averages are spread. */
export function stability(daily: Array<{ day: string; r: number; n: number }>): { weeks: number; good: number; spread: number | null } {
  const by = new Map<number, { r: number; n: number }>();
  for (const d of daily) { const w = Math.floor((Date.parse(d.day) / 86_400_000 + 3) / 7); const x = by.get(w) ?? { r: 0, n: 0 }; by.set(w, { r: x.r + d.r, n: x.n + d.n }); }
  // A week with a handful of signals says nothing about steadiness.
  const m = [...by.values()].filter((x) => x.n >= 10).map((x) => x.r / x.n), mean = m.reduce((p, q) => p + q, 0) / (m.length || 1);
  return { weeks: m.length, good: m.filter((x) => x > 0).length, spread: m.length > 1 ? Math.sqrt(m.reduce((p, x) => p + (x - mean) ** 2, 0) / (m.length - 1)) : null };
}

/** Nobody can say how these ended: their candles were never read again, long after the longest holding time. */
const LOST_MS = 2 * 86_400_000;

/** Signals from before the kind of market was written down. */
export const UNRECORDED = "NOT_RECORDED";
/** What results can be split by. The names of the columns below. */
export const DIMENSIONS = ["tf", "strategy", "regime", "version", "direction", "grade", "exchange"] as const;
/** Two at once, where one alone would hide the answer. */
const PAIRS = [["strategy", "tf"], ["strategy", "regime"], ["regime", "tf"]] as const;
export type Row = { key: string } & Stats;

/** Both kinds in one shape. A setup that is in both is counted once, as the published signal. */
export const allSignals = (now: number) => sql`
  with s as (
    select signal_id as id, symbol, entry_tf as tf, direction, ${STRICT}::text as grade, ${STRICT}::text as strategy, coalesce(confirmed_at, detected_at) as at, exit_at as ended_at, entry_status as status,
      realized_r as r, tp1_hit_at is not null as tp1, false as late, false as lost, coalesce(entry_price, trigger_price) as entry, stop_loss as stop, exchange,
      ${UNRECORDED}::text as regime, strategy_version as version, extract(epoch from exit_at - triggered_at) / 3600 as hours, null::jsonb as conditions,
      trigger_price as planned, coalesce(triggered_at, case when realized_r is not null then coalesce(confirmed_at, detected_at) end) as filled_at, null::float8 as cost
    from signals
  ), o as (
    select id, symbol, tf, direction, grade, strategy, confirmed_at as at, closed_at as ended_at, status, r, tp_hit > 0 as tp1, late,
      closed_at is null and (plan->>'entryExpiresMs')::float8 + (plan->>'maxHoldMs')::float8 + ${LOST_MS} < ${now} as lost,
      coalesce((state->>'fill')::float8, (plan->>'entry')::float8) as entry, (plan->>'stop')::float8 as stop, exchange,
      coalesce(regime, ${UNRECORDED}) as regime, coalesce(config_id, strategy_version) as version, ((state->>'closedMs')::float8 - (state->>'filledMs')::float8) / 3600000 as hours, context->'conditions' as conditions,
      (plan->>'entry')::float8 as planned, to_timestamp((state->>'filledMs')::float8 / 1000) as filled_at, cost_pct as cost
    from signal_ledger
  ), every as (
    select * from s union all
    select * from o where not exists (select 1 from s where s.symbol = o.symbol and s.tf = o.tf and s.direction = o.direction and s.at = o.at)
  )`;
const cell = sql`
  count(*)::int as found, count(r)::int as ended, (count(*) filter (where r > 0))::int as wins, (count(*) filter (where r is not null and tp1))::int as tp1,
  (count(*) filter (where r is null and status in ('EXPIRED', 'INVALIDATED', 'MISSED_ENTRY', 'CANCELLED')))::int as unfilled, (count(*) filter (where lost))::int as unknown, (count(*) filter (where late))::int as late,
  coalesce(sum(r), 0)::float8 as "sumR", coalesce(sum(r) filter (where r > 0), 0)::float8 as "upR", coalesce(-sum(r) filter (where r <= 0), 0)::float8 as "downR",
  coalesce(sum(r * r), 0)::float8 as "sqR", coalesce(sum(hours) filter (where r is not null), 0)::float8 as hours`;

export type ResultFilter = { tf: Timeframe | null; days: number };
/** Only known values reach the database; anything else means everything. */
export const readFilter = (q: URLSearchParams): ResultFilter => ({
  tf: SIGNAL_TIMEFRAMES.find((t) => t === q.get("tf")) ?? null,
  days: PERIODS.find((d) => String(d) === q.get("days")) ?? 0,
});

async function read({ tf, days }: ResultFilter) {
  const now = Date.now();
  const where = sql`where at >= ${new Date(days ? now - days * 86_400_000 : 0).toISOString()}::timestamptz ${tf ? sql`and tf = ${tf}` : sql``}`;
  const ask = async <T>(q: ReturnType<typeof sql>) => (await db.execute(sql`${allSignals(now)} ${q}`)).rows as T[];
  const column = (d: string) => sql.identifier(d);
  // One pass over the table answers every split: the database adds up, and only the sums travel.
  const sets = sql.join([sql`()`, ...DIMENSIONS.map((d) => sql`(${column(d)})`), ...PAIRS.map(([a, b]) => sql`(${column(a)}, ${column(b)})`)], sql`, `);
  const names = sql.join(DIMENSIONS.map(column), sql`, `);
  const [cells, pairs, conditions, daily, wins, recent, first] = await Promise.all([
    ask<Cell & Record<(typeof DIMENSIONS)[number], string | null>>(sql`select ${names}, ${cell} from every ${where} group by grouping sets (${sets})`),
    ask<Cell & { key: string }>(sql`select symbol as key, ${cell} from every ${where} group by symbol having count(r) > 0 order by count(r) desc, symbol limit 12`),
    ask<Cell & { key: string }>(sql`select c.value as key, ${cell} from every, jsonb_array_elements_text(conditions) c ${where} group by c.value`),
    ask<{ day: string; r: number; n: number }>(sql`select to_char(ended_at at time zone 'UTC', 'YYYY-MM-DD') as day, sum(r)::float8 as r, count(*)::int as n from every ${where} and r is not null and ended_at is not null group by 1 order by 1`),
    ask<{ w: string | null }>(sql`select string_agg(case when r > 0 then '1' else '0' end, '' order by ended_at, id) as w from every ${where} and r is not null and ended_at is not null`),
    ask<{ id: string; symbol: string; tf: string; direction: string; grade: string; exchange: string; endedAt: string; entry: number; stop: number; status: string; r: number }>(
      sql`select id, symbol, tf, direction, grade, exchange, (extract(epoch from ended_at) * 1000)::float8 as "endedAt", entry, stop, status, r from every ${where} and r is not null and ended_at is not null order by ended_at desc, id limit 30`),
    ask<{ at: number | null }>(sql`select (extract(epoch from min(at)) * 1000)::float8 as at from every`),
  ]);
  const order = (l: Row[]) => l.sort((a, b) => b.ended - a.ended || b.found - a.found);
  // No column is ever empty in the table itself, so an empty one was not part of that split.
  const split = (...by: string[]): Row[] => order(cells.filter((c) => DIMENSIONS.every((d) => (c[d] !== null) === by.includes(d))).map((c) => ({ key: by.map((d) => c[d as (typeof DIMENSIONS)[number]]).join("|"), ...statsOf([c]) })));
  const total = statsOf(cells.filter((c) => DIMENSIONS.every((d) => c[d] === null)));
  const since = first[0]?.at ?? null;
  const span = since === null ? 0 : Math.max(1, (now - Math.max(since, days ? now - days * 86_400_000 : 0)) / 86_400_000);
  return {
    filter: { tf, days }, at: now, since, minEnded: MIN_ENDED, few: FEW,
    total, perDay: span ? total.found / span : null, deepestFall: deepestFall(daily.map((d) => d.r)), losingStreak: streaks([...(wins[0]?.w ?? "")].map((x) => x === "1")), stability: stability(daily), daily,
    groups: {
      ...(Object.fromEntries(DIMENSIONS.map((d) => [d, split(d)])) as Record<(typeof DIMENSIONS)[number], Row[]>),
      "strategy|tf": split("strategy", "tf"), "strategy|regime": split("strategy", "regime"), "regime|tf": split("regime", "tf"),
      pair: pairs.map(({ key, ...c }): Row => ({ key, ...statsOf([c]) })), condition: order(conditions.map(({ key, ...c }) => ({ key, ...statsOf([c]) }))),
    },
    recent,
  };
}
export type SignalResults = Awaited<ReturnType<typeof read>>;
export const signalResults = (f: ResultFilter): Promise<SignalResults> => sharedAnswer(`signal-results:${f.tf}:${f.days}`, () => read(f));
