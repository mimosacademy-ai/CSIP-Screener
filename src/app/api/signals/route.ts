import { NextResponse } from "next/server";
import { and, desc, eq, gte, ilike, inArray, sql, type SQL } from "drizzle-orm";
import { db } from "@/db";
import { signals } from "@/db/schema";

export const dynamic = "force-dynamic";

const OPEN = ["SETUP_DETECTED", "WAITING_FOR_TRIGGER", "ENTRY_TRIGGERED", "ACTIVE_SIGNAL", "TP1_HIT", "TP2_HIT"];

export async function GET(req: Request) {
  const url = new URL(req.url);
  const conditions: SQL[] = [];

  const status = url.searchParams.get("status");
  if (status === "open") conditions.push(inArray(signals.status, OPEN));
  else if (status === "closed") conditions.push(inArray(signals.status, ["TP3_HIT", "STOP_LOSS_HIT", "EXPIRED", "INVALIDATED"]));
  else if (status) conditions.push(eq(signals.status, status));

  const direction = url.searchParams.get("direction");
  if (direction === "LONG" || direction === "SHORT") conditions.push(eq(signals.direction, direction));

  const tf = url.searchParams.get("tf");
  if (tf) conditions.push(eq(signals.entryTf, tf));

  const search = url.searchParams.get("search");
  if (search) conditions.push(ilike(signals.symbol, `%${search.toUpperCase()}%`));

  const minScore = Number(url.searchParams.get("minScore") ?? 0);
  if (minScore > 0) conditions.push(gte(signals.score, minScore));
  const rating = url.searchParams.get("rating");
  if (rating) conditions.push(eq(signals.rating, rating));
  const minRR = Number(url.searchParams.get("minRR") ?? 0);
  if (minRR > 0) conditions.push(gte(signals.rrTp1, minRR));
  const minWinRate = Number(url.searchParams.get("minWinRate") ?? 0);
  if (minWinRate > 0) conditions.push(gte(signals.historicalWinRate, minWinRate / 100));
  const minSample = Number(url.searchParams.get("minSample") ?? 0);
  if (minSample > 0) conditions.push(gte(signals.historicalSampleSize, minSample));

  const sort = url.searchParams.get("sort") ?? "score";
  const order =
    sort === "rr"
      ? desc(signals.rrTp1)
      : sort === "winRate"
        ? desc(sql`coalesce(${signals.historicalWinRate}, 0)`)
        : sort === "recent"
          ? desc(signals.detectedAt)
          : desc(signals.score);

  const limit = Math.min(500, Number(url.searchParams.get("limit") ?? 150));
  const where = conditions.length ? and(...conditions) : undefined;

  const rows = await db
    .select()
    .from(signals)
    .where(where)
    .orderBy(order)
    .limit(limit);

  const stats = await db
    .select({
      status: signals.status,
      direction: signals.direction,
      n: sql<number>`count(*)::int`,
    })
    .from(signals)
    .groupBy(signals.status, signals.direction);

  return NextResponse.json({ rows, count: rows.length, stats });
}

/** Mark a signal manually invalidated / resolved (audit trail keeps the row). */
export async function POST(req: Request) {
  const body = (await req.json()) as { id: number; action: "INVALIDATE" | "RESOLVE" };
  if (!body?.id) return NextResponse.json({ error: "id required" }, { status: 400 });
  if (body.action === "INVALIDATE") {
    await db
      .update(signals)
      .set({ status: "INVALIDATED", exitReason: "MANUAL", exitAt: new Date(), lastUpdatedAt: new Date() })
      .where(eq(signals.id, body.id));
  } else {
    await db
      .update(signals)
      .set({ status: "EXPIRED", exitReason: "MANUAL", exitAt: new Date(), lastUpdatedAt: new Date() })
      .where(eq(signals.id, body.id));
  }
  return NextResponse.json({ ok: true });
}
