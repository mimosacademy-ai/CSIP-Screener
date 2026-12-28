import { NextResponse } from "next/server";
import { and, desc, eq, inArray, sql, type SQL } from "drizzle-orm";
import { db } from "@/db";
import { signals as signalsTable, instruments } from "@/db/schema";
import { getSettings } from "@/lib/settings";
import { activePresetConfig } from "@/lib/engine/presets";
import { livePrice } from "@/lib/stream/priceHub";
import { evaluateEntryValidity } from "@/lib/engine/validity";
import { compareSignals } from "@/lib/engine/signal";
import type { Direction, Timeframe } from "@/lib/config";

export const dynamic = "force-dynamic";

const OPEN = ["SETUP_DETECTED", "WAITING_FOR_ENTRY", "VALID_ENTRY", "TRIGGERED", "ACTIVE_SIGNAL", "TP1_HIT", "TP2_HIT"];

/**
 * V3 ranked signal scanner.
 * Default ordering: rating bucket (A>B>C) -> score desc -> VALID_ENTRY first ->
 * risk-reward desc -> freshness desc. Filters are applied in SQL; entry validity is
 * recomputed from the cached live price (no indicator recompute).
 */
export async function GET(req: Request) {
  const url = new URL(req.url);
  const settings = await getSettings();
  const preset = await activePresetConfig();

  const conds: SQL[] = [inArray(signalsTable.status, OPEN)];
  const rating = url.searchParams.get("rating");
  if (rating && ["A", "B", "C"].includes(rating)) conds.push(eq(signalsTable.rating, rating));
  const direction = url.searchParams.get("direction");
  if (direction && ["LONG", "SHORT"].includes(direction)) conds.push(eq(signalsTable.direction, direction));
  const tf = url.searchParams.get("tf");
  if (tf && ["15m", "1h", "4h"].includes(tf)) conds.push(eq(signalsTable.entryTf, tf));
  const entryStatus = url.searchParams.get("entryStatus");
  if (entryStatus) {
    if (entryStatus === "VALID") conds.push(eq(signalsTable.entryStatus, "VALID_ENTRY"));
    else if (entryStatus === "WAITING") conds.push(inArray(signalsTable.entryStatus, ["WAITING_FOR_ENTRY"]));
    else if (entryStatus === "OPEN_RATED") conds.push(inArray(signalsTable.entryStatus, ["VALID_ENTRY", "WAITING_FOR_ENTRY", "TRIGGERED", "ACTIVE"]));
    else conds.push(eq(signalsTable.entryStatus, entryStatus));
  }
  const symbol = url.searchParams.get("symbol");
  if (symbol) conds.push(sql`${signalsTable.symbol} = ${symbol.toUpperCase()}`);
  const minScore = Number(url.searchParams.get("minScore") ?? 0);
  if (minScore > 0) conds.push(sql`${signalsTable.score} >= ${minScore}`);
  const minRR = Number(url.searchParams.get("minRR") ?? 0);
  if (minRR > 0) conds.push(sql`${signalsTable.rrTp1} >= ${minRR}`);
  const minWinRate = Number(url.searchParams.get("minWinRate") ?? 0);
  if (minWinRate > 0) conds.push(sql`coalesce(${signalsTable.historicalWinRate}, 0) >= ${minWinRate / 100}`);
  const minSample = Number(url.searchParams.get("minSample") ?? 0);
  if (minSample > 0) conds.push(sql`coalesce(${signalsTable.historicalSampleSize}, 0) >= ${minSample}`);
  const presetFilter = url.searchParams.get("preset");
  if (presetFilter) conds.push(eq(signalsTable.presetId, presetFilter));
  const exchange = url.searchParams.get("exchange");
  if (exchange) conds.push(eq(signalsTable.exchange, exchange));

  const limit = Math.min(400, Number(url.searchParams.get("limit") ?? 150));
  const rows = await db
    .select()
    .from(signalsTable)
    .where(and(...conds))
    .orderBy(
      sql`case ${signalsTable.rating} when 'A' then 0 when 'B' then 1 when 'C' then 2 else 3 end`,
      desc(signalsTable.score),
      desc(signalsTable.rrTp1),
      desc(signalsTable.detectedAt),
    )
    .limit(limit);

  const inst = await db.select({ symbol: instruments.symbol, tickSize: instruments.tickSize }).from(instruments);

  const enriched = rows.map((r) => {
    const lp = livePrice(r.symbol);
    const atr = (r.indicators as { atr?: { value?: number } })?.atr?.value ?? Math.abs(r.triggerPrice - r.stopLoss) / (preset.slAtrBuffer || 0.5);
    const v = evaluateEntryValidity(
      {
        direction: r.direction as Direction,
        triggerPrice: r.triggerPrice,
        entryZoneLow: r.entryZoneLow,
        entryZoneHigh: r.entryZoneHigh,
        stopLoss: r.stopLoss,
        tp1: r.tp1,
        tp2: r.tp2,
        tp3: r.tp3,
        invalidationLevel: r.invalidationLevel,
        entryPrice: r.entryPrice,
        entryStatus: r.entryStatus ?? r.status,
        status: r.status,
        triggerType: r.triggerType as "BREAKOUT" | "PULLBACK",
        entryTf: r.entryTf as Timeframe,
        confirmedAtMs: r.confirmedAt ? new Date(r.confirmedAt).getTime() : new Date(r.detectedAt).getTime(),
        detectedAtMs: new Date(r.detectedAt).getTime(),
        atr,
      },
      lp?.price ?? null,
      preset,
      settings,
      { priceStale: lp ? Date.now() - lp.updatedAt > 30_000 : true },
    );
    const tick = inst.find((i) => i.symbol === r.symbol)?.tickSize ?? 0.0001;
    const dec = Math.max(2, Math.min(10, (String(tick).split(".")[1] ?? "").length + 1));
    const f = (n: number | null | undefined) => (n === null || n === undefined || !Number.isFinite(n) ? null : Number(n.toFixed(dec)));
    return {
      id: r.id,
      signalId: r.signalId,
      symbol: r.symbol,
      exchange: r.exchange,
      provider: r.provider,
      timeframe: r.entryTf,
      direction: r.direction,
      presetId: r.presetId,
      strategyVersion: r.strategyVersion,
      score: r.score,
      rating: r.rating,
      entryStatus: v.entryStatus,
      entryValidityReason: v.reason,
      entryDistancePct: Number.isFinite(v.entryDistancePct) ? Number(v.entryDistancePct.toFixed(3)) : null,
      entryDistanceAtr: Number.isFinite(v.entryDistanceAtr) ? Number(v.entryDistanceAtr.toFixed(2)) : null,
      ageBars: v.ageBars,
      ageMs: v.ageMs,
      triggerPrice: f(r.triggerPrice),
      triggerType: r.triggerType,
      entryZoneLow: f(r.entryZoneLow),
      entryZoneHigh: f(r.entryZoneHigh),
      stopLoss: f(r.stopLoss),
      tp1: f(r.tp1),
      tp2: f(r.tp2),
      tp3: f(r.tp3),
      rrTp1: r.rrTp1,
      rrTp2: r.rrTp2,
      rrTp3: r.rrTp3,
      livePrice: lp ? lp.price : null,
      livePriceStale: lp ? Date.now() - lp.updatedAt > 30_000 : true,
      historicalWinRate: r.historicalWinRate,
      historicalSampleSize: r.historicalSampleSize,
      historicalPeriodDays: r.historicalPeriodDays,
      detectedAt: r.detectedAt,
      confirmedAt: r.confirmedAt,
      lastUpdatedAt: r.lastUpdatedAt,
      // Detail payloads (score breakdown / gates / MTF) are only needed for the
      // selected signal — they are fetched by /api/signal/[id]. Omitting them
      // from the list keeps the scanner response small.
      reasons: r.reasons,
      gates: r.gates,
      scoreBreakdown: [],
      mtf: r.mtf,
    };
  });

  // Stable ranking: rating bucket -> score -> entry validity -> RR -> freshness.
  const ranked = [...enriched].sort((a, b) =>
    compareSignals({ rating: a.rating, score: a.score, entryStatus: a.entryStatus, rrTp1: a.rrTp1, detectedAtMs: new Date(a.detectedAt).getTime() }, { rating: b.rating, score: b.score, entryStatus: b.entryStatus, rrTp1: b.rrTp1, detectedAtMs: new Date(b.detectedAt).getTime() }),
  );

  const counts = {
    A: enriched.filter((r) => r.rating === "A").length,
    B: enriched.filter((r) => r.rating === "B").length,
    C: enriched.filter((r) => r.rating === "C").length,
    validEntries: enriched.filter((r) => r.entryStatus === "VALID_ENTRY" || r.entryStatus === "TRIGGERED" || r.entryStatus === "ACTIVE").length,
    waiting: enriched.filter((r) => r.entryStatus === "WAITING_FOR_ENTRY").length,
    invalidated: enriched.filter((r) => ["MISSED_ENTRY", "EXPIRED", "INVALIDATED"].includes(r.entryStatus)).length,
  };

  return NextResponse.json({
    rows: ranked,
    detailAvailable: true,
    count: ranked.length,
    counts,
    preset: { id: preset.id, name: preset.name, version: preset.version, entryToleranceAtr: preset.entryToleranceAtr, expiryCandles: preset.expiryCandles, minRating: preset.minRating, minRiskReward: preset.minRiskReward },
    ranking: "rating bucket (A>B>C) -> score desc -> VALID_ENTRY first -> risk-reward desc -> freshness desc",
    ratingModel: { A: "80-100 strong", B: "65-79 moderate", C: "50-64 weak/developing", below50: "WAIT / LOW CONFIDENCE (not actionable)" },
    disclaimer: "Rating measures technical setup quality; it is NOT a win probability. Historical win rate is a separate statistic with its own sample size.",
  });
}
