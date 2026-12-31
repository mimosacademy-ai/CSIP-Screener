import { NextResponse } from "next/server";
import { and, desc, eq } from "drizzle-orm";
import { db } from "@/db";
import { backtestResults, instruments, signals } from "@/db/schema";
import { getEffectiveSettings, rulesByTimeframe } from "@/lib/engine/presets";
import { ALL_TIMEFRAMES, TF_MS, type Timeframe } from "@/lib/config";
import { getCandles } from "@/lib/engine/candles";
import { analyzeMultiTimeframe } from "@/lib/engine/mtf";
import { decideSignal } from "@/lib/engine/signal";
import { smcSeries } from "@/lib/indicators/smc";
import { closes, ema } from "@/lib/indicators/core";

export const dynamic = "force-dynamic";
export const maxDuration = 120;

export async function GET(req: Request, ctx: { params: Promise<{ symbol: string }> }) {
  const { symbol: rawSymbol } = await ctx.params;
  const symbol = decodeURIComponent(rawSymbol).toUpperCase();
  const url = new URL(req.url);
  const settings = await getEffectiveSettings();
  const requestedTf = url.searchParams.get("tf");
  if (requestedTf !== null && !(ALL_TIMEFRAMES as readonly string[]).includes(requestedTf)) {
    return NextResponse.json({ error: `Unsupported timeframe: ${requestedTf}` }, { status: 400 });
  }
  const entryTf = (requestedTf ?? settings.preferredTimeframe) as Timeframe;

  const inst = await db.select().from(instruments).where(eq(instruments.symbol, symbol)).limit(1);
  if (!inst.length) {
    return NextResponse.json({ error: `Pair ${symbol} is not in the screening universe` }, { status: 404 });
  }

  const mtf = await analyzeMultiTimeframe(symbol, settings, {});
  const rules = await rulesByTimeframe();
  const decision = decideSignal(
    symbol,
    mtf,
    settings,
    { symbol, tickSize: inst[0].tickSize, pricePrecision: inst[0].pricePrecision },
    rules,
  );

  // ---- chart payload for the recommended entry timeframe ----
  const chartTf = url.searchParams.has("tf") ? entryTf : (decision.recommendedTf ?? entryTf);
  // Same window as the analysis, so EMA200 and structure on the chart match it.
  const candleRes = await getCandles(symbol, chartTf, settings.candlesPerTimeframe[chartTf], {});
  const chartCandles = candleRes.candles;
  const emaSeries = ema(closes(chartCandles), settings.emaPeriod);
  const smc = smcSeries(chartCandles, {
    ...settings.smc,
    emaLength: settings.emaPeriod,
    tp1Atr: settings.tpR[0],
    tp2Atr: settings.tpR[1],
    tp3Atr: settings.tpR[2],
  });
  const recentEvents = smc.events.slice(-60);
  const recentZones = smc.zones.slice(-40);

  // ---- historical performance for the recommended setup's own configuration ----
  // The chart timeframe is only a view. Do not attach a backtest from another
  // preset, strategy version, or an unrequested research timeframe to it.
  const rec = decision.recommended;
  const backtestRules = rec ? rules[rec.tf] : undefined;
  const btRows = rec && backtestRules
    ? await db
        .select()
        .from(backtestResults)
        .where(
          and(
            eq(backtestResults.symbol, symbol),
            eq(backtestResults.entryTf, rec.tf),
            eq(backtestResults.periodDays, backtestRules.settings.backtestPeriodDays),
            eq(backtestResults.presetId, backtestRules.presetId),
            eq(backtestResults.strategyVersion, backtestRules.settings.strategyVersion),
            eq(backtestResults.direction, "BOTH"),
          ),
        )
        .limit(1)
    : [];
  const btForDirection = btRows[0] ?? null;

  const liveSignals = await db
    .select()
    .from(signals)
    .where(eq(signals.symbol, symbol))
    .orderBy(desc(signals.detectedAt))
    .limit(25);

  return NextResponse.json({
    instrument: inst[0],
    provider: mtf.provider,
    entryTf: chartTf,
    mtf: {
      rows: mtf.rows.map((r) => ({
        tf: r.tf,
        label: r.label,
        direction: r.direction,
        score: r.score,
        close: r.close,
        bars: r.bars,
        closeTimeMs: r.closeTimeMs,
        ema200: r.ema200,
        smc: r.smc,
        vuManChu: r.vuManChu,
        asi: r.asi,
        macd: r.macd,
        atr: r.atr,
        stale: r.stale,
      })),
      alignment: mtf.alignment,
      failures: (mtf as unknown as { failures?: string[] }).failures ?? [],
    },
    decision,
    chart: {
      tf: chartTf,
      tfMs: TF_MS[chartTf],
      candles: chartCandles.map((c) => ({
        time: Math.floor(c.openTimeMs / 1000),
        openTimeMs: c.openTimeMs,
        closeTimeMs: c.closeTimeMs,
        open: c.open,
        high: c.high,
        low: c.low,
        close: c.close,
        volume: c.volume,
      })),
      ema200: chartCandles.map((c, i) => ({ time: Math.floor(c.openTimeMs / 1000), value: emaSeries[i] })),
      zones: recentZones.map((z) => ({ ...z, openTimeMs: z.openTimeMs })),
      events: recentEvents.map((e) => ({
        kind: e.kind,
        side: e.side,
        time: Math.floor(e.openTimeMs / 1000),
        price: e.price,
      })),
      stale: candleRes.stale,
      source: candleRes.source,
      provider: candleRes.provider,
    },
    backtest: btForDirection
      ? {
          symbol: btForDirection.symbol,
          direction: btForDirection.direction,
          entryTf: btForDirection.entryTf,
          periodDays: btForDirection.periodDays,
          sampleSize: btForDirection.sampleSize,
          sufficientData: btForDirection.sufficientData,
          metrics: btForDirection.metrics,
          walkForward: btForDirection.walkForward,
          dataFromMs: btForDirection.dataFromMs,
          dataToMs: btForDirection.dataToMs,
          computedAt: btForDirection.computedAt,
        }
      : null,
    liveSignals,
    settings: {
      emaPeriod: settings.emaPeriod,
      atrPeriod: settings.atrPeriod,
      asi: settings.asi,
      macd: settings.macd,
      smc: settings.smc,
      vuManChu: settings.vuManChu,
      weights: settings.scoreWeights,
      slAtrBuffer: settings.slAtrBuffer,
      tpR: settings.tpR,
      minScore: settings.minScore,
      minRiskReward: settings.minRiskReward,
    },
  });
}
