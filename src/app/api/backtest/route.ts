import { NextResponse } from "next/server";
import { and, desc, eq, inArray, type SQL } from "drizzle-orm";
import { db } from "@/db";
import { backtestJobs, backtestResults, instruments } from "@/db/schema";
import { MIN_SAMPLE, runningJobId, startBacktestJob } from "@/lib/engine/backtest";
import { getEffectiveSettings, presetForTimeframe } from "@/lib/engine/presets";
import { mergeRuns, summarize, type BacktestMetrics, type ReplayTrade } from "@/lib/engine/replay";
import type { Timeframe } from "@/lib/config";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

const FRAMES: Timeframe[] = ["15m", "1h", "4h"];

/** Stored results for one frame and period under that frame's own preset, plus their combined statistics. */
export async function GET(req: Request) {
  const url = new URL(req.url);
  const chosen = await getEffectiveSettings();
  const symbol = url.searchParams.get("symbol")?.toUpperCase();
  const requestedTf = url.searchParams.get("tf");
  if (requestedTf !== null && !FRAMES.includes(requestedTf as Timeframe)) {
    return NextResponse.json({ error: `Unsupported backtest timeframe: ${requestedTf}` }, { status: 400 });
  }
  const tf = (requestedTf ?? chosen.backtestEntryTf) as Timeframe;
  const settings = await getEffectiveSettings(tf);
  const presetId = presetForTimeframe(tf).id;
  const days = Number(url.searchParams.get("days")) || settings.backtestPeriodDays;
  const conds: SQL[] = [
    eq(backtestResults.direction, "BOTH"),
    eq(backtestResults.entryTf, tf),
    eq(backtestResults.periodDays, days),
    eq(backtestResults.presetId, presetId),
    eq(backtestResults.strategyVersion, settings.strategyVersion),
  ];
  if (symbol) conds.push(eq(backtestResults.symbol, symbol));
  const stored = await db.select().from(backtestResults).where(and(...conds)).orderBy(desc(backtestResults.sampleSize));
  // Once a run has the comparison with chance, pairs left over from older runs would
  // only block it, so they are left out until they are tested again.
  const compared = (r: (typeof stored)[number]) => Boolean((r.metrics as BacktestMetrics).chance);
  const rows = stored.some(compared) ? stored.filter((r) => compared(r) || !r.sufficientData) : stored;
  await runningJobId();
  const jobs = await db.select().from(backtestJobs).orderBy(desc(backtestJobs.startedAt)).limit(5);

  const usable = rows.filter((r) => r.sufficientData);
  const combined = usable.length
    ? summarize(
        mergeRuns(
          usable.map((r) => {
            const m = r.metrics as BacktestMetrics;
            return {
              trades: (r.trades ?? []) as ReplayTrade[], signals: m.totalSignals, unfilled: m.unfilled, openAtEnd: m.openAtEnd,
              setups: [], funnel: m.funnel, chance: m.chance,
              ...(m.fundingComplete !== undefined ? { fundingComplete: m.fundingComplete } : {}),
              ...(m.fundingWarning ? { fundingWarning: m.fundingWarning } : {}),
            };
          }),
        ),
        settings,
        Math.min(...usable.map((r) => r.dataFromMs ?? Infinity)),
        Math.max(...usable.map((r) => r.dataToMs ?? 0)),
      )
    : null;
  return NextResponse.json({ tf, days, preset: presetId, minSample: MIN_SAMPLE, combined, rows, jobs });
}

/** Starts a replay in the background. `wait: true` answers when it has finished. */
export async function POST(req: Request) {
  const body = (await req.json().catch(() => ({}))) as { symbols?: unknown; limit?: unknown; periodDays?: unknown; entryTf?: unknown; wait?: unknown };
  if (body.entryTf !== undefined && !FRAMES.includes(body.entryTf as Timeframe)) {
    return NextResponse.json({ error: `Unsupported backtest timeframe: ${String(body.entryTf)}` }, { status: 400 });
  }
  const settings = await getEffectiveSettings();
  const periodDays = Math.round(Math.max(7, Math.min(365, Number(body.periodDays) || settings.backtestPeriodDays)));
  const entryTf = (body.entryTf as Timeframe | undefined) ?? settings.backtestEntryTf;

  const live = await runningJobId();
  if (live !== null) return NextResponse.json({ error: "A backtest is already running.", jobId: live }, { status: 409 });

  const wanted = Array.isArray(body.symbols) ? body.symbols.filter((s): s is string => typeof s === "string").map((s) => s.toUpperCase()).slice(0, 60) : [];
  const limit = Math.max(1, Math.min(60, Number(body.limit) || 20));
  const known = wanted.length
    ? await db.select({ symbol: instruments.symbol }).from(instruments).where(inArray(instruments.symbol, wanted))
    : await db.select({ symbol: instruments.symbol }).from(instruments).orderBy(instruments.rank).limit(limit);
  if (!known.length) {
    return NextResponse.json({ error: wanted.length ? "None of these pairs is in the scanned universe." : "No pairs yet. Run a scan first." }, { status: 400 });
  }
  const { jobId, done } = await startBacktestJob({ symbols: known.map((k) => k.symbol), periodDays, entryTf });
  if (body.wait === true) return NextResponse.json({ jobId, ...(await done) });
  done.catch((err) => console.error("[backtest]", (err as Error).message));
  return NextResponse.json({ jobId, pairs: known.length }, { status: 202 });
}
