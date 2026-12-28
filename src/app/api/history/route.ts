import { NextResponse } from "next/server";
import { desc, sql } from "drizzle-orm";
import { db } from "@/db";
import { signals } from "@/db/schema";

export const dynamic = "force-dynamic";

/** Persistent signal history + realised performance (auditable, never reset). */
export async function GET(req: Request) {
  const url = new URL(req.url);
  const limit = Math.min(400, Number(url.searchParams.get("limit") ?? 120));
  const symbol = url.searchParams.get("symbol");

  const rows = await db
    .select()
    .from(signals)
    .where(symbol ? sql`${signals.symbol} = ${symbol.toUpperCase()}` : sql`true`)
    .orderBy(desc(signals.detectedAt))
    .limit(limit);

  const agg = await db
    .select({
      status: signals.status,
      direction: signals.direction,
      n: sql<number>`count(*)::int`,
      avgR: sql<number>`coalesce(avg(${signals.realizedR}), 0)::float8`,
      totalR: sql<number>`coalesce(sum(${signals.realizedR}), 0)::float8`,
      wins: sql<number>`count(*) filter (where ${signals.realizedR} > 0)::int`,
      losses: sql<number>`count(*) filter (where ${signals.realizedR} < 0)::int`,
      avgScore: sql<number>`coalesce(avg(${signals.score}), 0)::float8`,
    })
    .from(signals)
    .where(sql`${signals.exitAt} is not null`)
    .groupBy(signals.status, signals.direction);

  const byRating = await db
    .select({
      rating: signals.rating,
      direction: signals.direction,
      n: sql<number>`count(*)::int`,
      avgR: sql<number>`coalesce(avg(${signals.realizedR}), 0)::float8`,
      wins: sql<number>`count(*) filter (where ${signals.realizedR} > 0)::int`,
      closed: sql<number>`count(*) filter (where ${signals.exitAt} is not null)::int`,
    })
    .from(signals)
    .groupBy(signals.rating, signals.direction);

  const totals = {
    stored: rows.length,
    resolved: agg.reduce((a, b) => a + b.n, 0),
    wins: agg.reduce((a, b) => a + b.wins, 0),
    losses: agg.reduce((a, b) => a + b.losses, 0),
    totalR: agg.reduce((a, b) => a + b.totalR, 0),
  };
  const closed = totals.wins + totals.losses;
  const winRate = closed ? (totals.wins / closed) * 100 : null;

  return NextResponse.json({
    rows,
    agg,
    byRating,
    totals: { ...totals, closed, winRate, sampleSize: closed },
    note:
      closed === 0
        ? "INSUFFICIENT HISTORICAL DATA — no signal has resolved yet. Run the backtesting engine (POST /api/backtest) for genuine historical statistics."
        : undefined,
  });
}
