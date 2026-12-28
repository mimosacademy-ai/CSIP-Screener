import { NextResponse } from "next/server";
import { and, desc, eq, inArray, sql } from "drizzle-orm";
import { db } from "@/db";
import { backtestJobs, backtestResults, instruments } from "@/db/schema";
import { getSettings } from "@/lib/settings";
import { runBacktestJob } from "@/lib/engine/backtest";
import { TF_MS } from "@/lib/config";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

export async function GET(req: Request) {
  const url = new URL(req.url);
  const symbol = url.searchParams.get("symbol");
  const rows = symbol
    ? await db.select().from(backtestResults).where(eq(backtestResults.symbol, symbol.toUpperCase())).limit(20)
    : await db.select().from(backtestResults).orderBy(desc(backtestResults.computedAt)).limit(80);
  const jobs = await db.select().from(backtestJobs).orderBy(desc(backtestJobs.startedAt)).limit(5);
  return NextResponse.json({ rows, jobs });
}

export async function POST(req: Request) {
  const body = (await req.json().catch(() => ({}))) as {
    symbols?: string[];
    all?: boolean;
    limit?: number;
    periodDays?: number;
    entryTf?: string;
    onlyTf?: boolean;
  };
  const settings = await getSettings();
  const periodDays = body.periodDays ?? settings.backtestPeriodDays;
  const entryTf = (body.entryTf ?? settings.backtestEntryTf) as keyof typeof TF_MS;

  let symbols: string[] = [];
  if (body.all) {
    const rows = await db
      .select({ symbol: instruments.symbol })
      .from(instruments)
      .where(sql`${instruments.historyOk} = true`)
      .orderBy(instruments.rank)
      .limit(Math.min(60, body.limit ?? 25));
    symbols = rows.map((r) => r.symbol);
  } else if (body.symbols?.length) {
    symbols = body.symbols.map((s) => s.toUpperCase());
  } else {
    const rows = await db
      .select({ symbol: backtestResults.symbol })
      .from(backtestResults)
      .where(and(inArray(backtestResults.direction, ["LONG", "SHORT"])))
      .groupBy(backtestResults.symbol)
      .limit(10);
    symbols = rows.map((r) => r.symbol);
  }

  if (!symbols.length) {
    return NextResponse.json({ error: "No symbols available. Run a scan first (POST /api/scan)." }, { status: 400 });
  }

  // Run synchronously for small batches so the UI can show real results at once.
  if (symbols.length <= 3) {
    const res = await runBacktestJob({ symbols, periodDays, entryTf, concurrency: 1 });
    return NextResponse.json({ mode: "SYNC", ...res, symbols });
  }
  const res = await runBacktestJob({ symbols, periodDays, entryTf, concurrency: settings.backtestConcurrency });
  return NextResponse.json({ mode: "BATCH", ...res, symbols });
}
