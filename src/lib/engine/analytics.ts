/**
 * Rating performance analytics (V3).
 *
 * All figures are computed from ACTUAL signal records. Win rate is calculated as
 * Wins / (Wins + Losses) × 100 — expired, invalidated, missed and unresolved
 * signals are tracked separately and NEVER included in the denominator.
 *
 * Every win rate is accompanied by its sample size, and small samples are flagged.
 */
import { and, desc, eq, sql, type SQL } from "drizzle-orm";
import { db } from "@/db";
import { signals as signalsTable, signalOutcomes, backtestResults } from "@/db/schema";
import { STRATEGY_VERSION, type Timeframe } from "@/lib/config";
import { wilson } from "./replay";

export type RatingBucket = {
  rating: string;
  totalSignals: number;
  active: number;
  closed: number;
  wins: number;
  losses: number;
  expired: number;
  invalidated: number;
  missed: number;
  winRate: number | null;
  avgR: number | null;
  totalR: number;
  profitFactor: number | null;
  maxDrawdownR: number;
  sampleSize: number;
  smallSample: boolean;
  confidenceInterval: [number, number] | null;
  method: string;
};

export type RatingPerformance = {
  scope: { exchange: string | null; presetId: string | null; strategyVersion: string; timeframe: string | null; source: "LIVE" | "BACKTEST" | "ALL" };
  buckets: RatingBucket[];
  totals: { totalSignals: number; active: number; closed: number; wins: number; losses: number; winRate: number | null; sampleSize: number };
  byTimeframe: Array<{ timeframe: string; totalSignals: number; closed: number; wins: number; losses: number; winRate: number | null; sampleSize: number; smallSample: boolean }>;
  byPreset: Array<{ presetId: string; totalSignals: number; closed: number; wins: number; losses: number; winRate: number | null; sampleSize: number; smallSample: boolean }>;
  byDirection: Array<{ direction: string; totalSignals: number; closed: number; wins: number; losses: number; winRate: number | null; sampleSize: number; smallSample: boolean }>;
  /** Signals with and against Bitcoin; "unknown" holds Bitcoin itself and signals older than the label. */
  byBtc: Array<{ btc: string; totalSignals: number; closed: number; wins: number; losses: number; winRate: number | null; avgR: number | null; confidenceInterval: [number, number] | null; sampleSize: number; smallSample: boolean }>;
  evaluationMethod: string;
  generatedAt: string;
};

export const EVALUATION_METHOD =
  "WIN = TP1 reached before Stop Loss · LOSS = Stop Loss reached before TP1 · EXPIRED / INVALIDATED / MISSED_ENTRY are tracked separately and excluded from the win-rate denominator.";

type Scope = { exchange?: string | null; presetId?: string | null; timeframe?: string | null; from?: Date | null; to?: Date | null; source?: "LIVE" | "BACKTEST" | "ALL" };

function buildWhere(scope: Scope): SQL {
  const conds: SQL[] = [];
  if (scope.exchange) conds.push(sql`${signalsTable.exchange} = ${scope.exchange}`);
  if (scope.presetId) conds.push(sql`${signalsTable.presetId} = ${scope.presetId}`);
  if (scope.timeframe) conds.push(sql`${signalsTable.entryTf} = ${scope.timeframe}`);
  if (scope.from) conds.push(sql`${signalsTable.detectedAt} >= ${scope.from.toISOString()}`);
  if (scope.to) conds.push(sql`${signalsTable.detectedAt} <= ${scope.to.toISOString()}`);
  return conds.length ? sql.join(conds, sql` and `) : sql`true`;
}

export async function ratingPerformance(scope: Scope = {}): Promise<RatingPerformance> {
  const where = buildWhere(scope);
  const ratings = ["A+", "A", "B", "NONE"];

  // Aggregate the realised outcomes recorded on the signal rows themselves.
  const rows = await db
    .select({
      rating: signalsTable.rating,
      n: sql<number>`count(*)::int`,
      active: sql<number>`count(*) filter (where ${signalsTable.exitAt} is null and ${signalsTable.status} in ('SETUP_DETECTED','ACTIVE_SIGNAL','TP1_HIT','TP2_HIT'))::int`,
      closed: sql<number>`count(*) filter (where ${signalsTable.exitAt} is not null)::int`,
      wins: sql<number>`count(*) filter (where ${signalsTable.tp1HitAt} is not null)::int`,
      losses: sql<number>`count(*) filter (where ${signalsTable.status} = 'STOP_LOSS_HIT')::int`,
      expired: sql<number>`count(*) filter (where ${signalsTable.entryStatus} = 'EXPIRED')::int`,
      invalidated: sql<number>`count(*) filter (where ${signalsTable.entryStatus} = 'INVALIDATED')::int`,
      missed: sql<number>`count(*) filter (where ${signalsTable.entryStatus} = 'MISSED_ENTRY')::int`,
      avgR: sql<number>`coalesce(avg(${signalsTable.realizedR}) filter (where ${signalsTable.exitAt} is not null), 0)::float8`,
      totalR: sql<number>`coalesce(sum(${signalsTable.realizedR}), 0)::float8`,
      maxFav: sql<number>`coalesce(max(${signalsTable.maxFavorableR}), 0)::float8`,
    })
    .from(signalsTable)
    .where(where)
    .groupBy(signalsTable.rating);

  const buckets: RatingBucket[] = [];
  // Equity curve per rating bucket for max drawdown (chronological).
  for (const rating of ratings) {
    const r = rows.find((x) => x.rating === rating);
    const closed = r?.closed ?? 0;
    const wins = r?.wins ?? 0;
    const losses = r?.losses ?? 0;
    const winsPlusLosses = wins + losses;
    const winRate = winsPlusLosses > 0 ? (wins / winsPlusLosses) * 100 : null;
    // drawdown from the realised R sequence
    const seq = await db
      .select({ r: signalsTable.realizedR, at: signalsTable.exitAt })
      .from(signalsTable)
      .where(and(where, eq(signalsTable.rating, rating), sql`${signalsTable.exitAt} is not null`))
      .orderBy(signalsTable.exitAt);
    let equity = 0;
    let peak = 0;
    let dd = 0;
    for (const s of seq) {
      equity += s.r ?? 0;
      peak = Math.max(peak, equity);
      dd = Math.max(dd, peak - equity);
    }
    const grossWin = seq.filter((x) => (x.r ?? 0) > 0).reduce((a, b) => a + (b.r ?? 0), 0);
    const grossLoss = Math.abs(seq.filter((x) => (x.r ?? 0) < 0).reduce((a, b) => a + (b.r ?? 0), 0));
    buckets.push({
      rating,
      totalSignals: r?.n ?? 0,
      active: r?.active ?? 0,
      closed,
      wins,
      losses,
      expired: r?.expired ?? 0,
      invalidated: r?.invalidated ?? 0,
      missed: r?.missed ?? 0,
      winRate,
      avgR: closed ? (r?.avgR ?? 0) : null,
      totalR: r?.totalR ?? 0,
      profitFactor: grossLoss > 0 ? grossWin / grossLoss : null,
      maxDrawdownR: dd,
      sampleSize: winsPlusLosses,
      smallSample: winsPlusLosses < 30,
      confidenceInterval: winRate !== null ? wilson(wins, winsPlusLosses) : null,
      method: EVALUATION_METHOD,
    });
  }

  const group = async <K extends string>(col: SQL | typeof signalsTable.entryTf | typeof signalsTable.direction | typeof signalsTable.presetId | typeof signalsTable.btcAlignment, label: K) => {
    const q = await db
      .select({
        key: sql<string>`${col}`,
        n: sql<number>`count(*)::int`,
        closed: sql<number>`count(*) filter (where ${signalsTable.exitAt} is not null)::int`,
        wins: sql<number>`count(*) filter (where ${signalsTable.tp1HitAt} is not null)::int`,
        losses: sql<number>`count(*) filter (where ${signalsTable.status} = 'STOP_LOSS_HIT')::int`,
        avgR: sql<number | null>`avg(${signalsTable.realizedR}) filter (where ${signalsTable.exitAt} is not null)::float8`,
      })
      .from(signalsTable)
      .where(where)
      .groupBy(sql`${col}`);
    return q.map((x) => {
      const wl = x.wins + x.losses;
      const key = { [label]: x.key ?? "unknown" } as Record<K, string>;
      return {
        ...key,
        totalSignals: x.n,
        closed: x.closed,
        wins: x.wins,
        losses: x.losses,
        winRate: wl > 0 ? (x.wins / wl) * 100 : null,
        avgR: x.avgR,
        confidenceInterval: wl > 0 ? wilson(x.wins, wl) : null,
        sampleSize: wl,
        smallSample: wl < 30,
      };
    });
  };

  const byTimeframe = await group(signalsTable.entryTf, "timeframe");
  const byPreset = await group(signalsTable.presetId, "presetId");
  const byDirection = await group(signalsTable.direction, "direction");
  const byBtc = await group(signalsTable.btcAlignment, "btc");

  const totals = buckets.reduce(
    (acc, b) => {
      acc.totalSignals += b.totalSignals;
      acc.active += b.active;
      acc.closed += b.closed;
      acc.wins += b.wins;
      acc.losses += b.losses;
      acc.sampleSize += b.sampleSize;
      return acc;
    },
    { totalSignals: 0, active: 0, closed: 0, wins: 0, losses: 0, winRate: null as number | null, sampleSize: 0 },
  );
  totals.winRate = totals.sampleSize > 0 ? (totals.wins / totals.sampleSize) * 100 : null;

  return {
    scope: {
      exchange: scope.exchange ?? null,
      presetId: scope.presetId ?? null,
      strategyVersion: STRATEGY_VERSION,
      timeframe: scope.timeframe ?? null,
      source: scope.source ?? "ALL",
    },
    buckets,
    totals,
    byTimeframe,
    byPreset,
    byDirection,
    byBtc,
    evaluationMethod: EVALUATION_METHOD,
    generatedAt: new Date().toISOString(),
  };
}

/** Backtested rating performance, clearly separated from live forward-tracking. */
export async function backtestRatingPerformance(periodDays: number, entryTf: Timeframe) {
  const rows = await db
    .select()
    .from(backtestResults)
    .where(and(eq(backtestResults.periodDays, periodDays), eq(backtestResults.entryTf, entryTf)))
    .orderBy(desc(backtestResults.computedAt))
    .limit(400);
  return rows.map((r) => ({
    symbol: r.symbol,
    direction: r.direction,
    entryTf: r.entryTf,
    periodDays: r.periodDays,
    sampleSize: r.sampleSize,
    sufficientData: r.sufficientData,
    metrics: r.metrics as Record<string, unknown>,
  }));
}

/** Historical signal records for the Signal History section. */
export async function signalHistory(opts: {
  rating?: string;
  timeframe?: string;
  direction?: string;
  presetId?: string;
  exchange?: string;
  symbol?: string;
  outcome?: string;
  from?: Date | null;
  to?: Date | null;
  limit?: number;
}) {
  const conds: SQL[] = [];
  if (opts.rating) conds.push(eq(signalsTable.rating, opts.rating));
  if (opts.timeframe) conds.push(eq(signalsTable.entryTf, opts.timeframe));
  if (opts.direction) conds.push(eq(signalsTable.direction, opts.direction));
  if (opts.presetId) conds.push(eq(signalsTable.presetId, opts.presetId));
  if (opts.exchange) conds.push(eq(signalsTable.exchange, opts.exchange));
  if (opts.symbol) conds.push(sql`${signalsTable.symbol} = ${opts.symbol.toUpperCase()}`);
  if (opts.outcome === "closed") conds.push(sql`${signalsTable.exitAt} is not null`);
  if (opts.outcome === "open") conds.push(sql`${signalsTable.exitAt} is null`);
  else if (opts.outcome && opts.outcome !== "closed") conds.push(eq(signalsTable.entryStatus, opts.outcome));
  if (opts.from) conds.push(sql`${signalsTable.detectedAt} >= ${opts.from.toISOString()}`);
  if (opts.to) conds.push(sql`${signalsTable.detectedAt} <= ${opts.to.toISOString()}`);
  const where = conds.length ? sql.join(conds, sql` and `) : sql`true`;
  const limit = Math.min(1000, opts.limit ?? 300);

  const rows = await db.select().from(signalsTable).where(where).orderBy(desc(signalsTable.detectedAt)).limit(limit);

  const agg = await db
    .select({
      rating: signalsTable.rating,
      timeframe: signalsTable.entryTf,
      direction: signalsTable.direction,
      presetId: signalsTable.presetId,
      n: sql<number>`count(*)::int`,
      wins: sql<number>`count(*) filter (where ${signalsTable.tp1HitAt} is not null)::int`,
      losses: sql<number>`count(*) filter (where ${signalsTable.status} = 'STOP_LOSS_HIT')::int`,
      avgR: sql<number>`coalesce(avg(${signalsTable.realizedR}) filter (where ${signalsTable.exitAt} is not null), 0)::float8`,
      avgScore: sql<number>`coalesce(avg(${signalsTable.score}), 0)::float8`,
      avgHoldMs: sql<number>`coalesce(avg(extract(epoch from (${signalsTable.exitAt} - ${signalsTable.detectedAt})) * 1000) filter (where ${signalsTable.exitAt} is not null), 0)::float8`,
    })
    .from(signalsTable)
    .where(where)
    .groupBy(signalsTable.rating, signalsTable.entryTf, signalsTable.direction, signalsTable.presetId);

  const outcomes = await db
    .select({ outcome: signalOutcomes.outcome, n: sql<number>`count(*)::int` })
    .from(signalOutcomes)
    .groupBy(signalOutcomes.outcome);

  return {
    rows: rows.map((r) => ({
      signalId: r.signalId,
      symbol: r.symbol,
      exchange: r.exchange,
      provider: r.provider,
      timeframe: r.entryTf,
      direction: r.direction,
      presetId: r.presetId,
      strategyVersion: r.strategyVersion,
      rating: r.rating,
      score: r.score,
      entryStatus: r.entryStatus,
      btcAlignment: r.btcAlignment,
      detectedAt: r.detectedAt,
      confirmedAt: r.confirmedAt,
      triggerPrice: r.triggerPrice,
      entryPrice: r.entryPrice,
      stopLoss: r.stopLoss,
      tp1: r.tp1,
      tp2: r.tp2,
      tp3: r.tp3,
      rrTp1: r.rrTp1,
      realizedR: r.realizedR,
      exitReason: r.exitReason,
      exitAt: r.exitAt,
      durationMs: r.exitAt ? new Date(r.exitAt).getTime() - new Date(r.detectedAt).getTime() : null,
    })),
    aggregates: agg.map((a) => {
      const wl = a.wins + a.losses;
      return { ...a, winRate: wl > 0 ? (a.wins / wl) * 100 : null, sampleSize: wl, smallSample: wl < 30 };
    }),
    outcomeCounts: outcomes,
    evaluationMethod: EVALUATION_METHOD,
    count: rows.length,
  };
}
