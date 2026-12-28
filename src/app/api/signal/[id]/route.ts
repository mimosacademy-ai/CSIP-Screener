import { NextResponse } from "next/server";
import { and, eq, gte, lte } from "drizzle-orm";
import { db } from "@/db";
import { candles as candlesTable, instruments, signals } from "@/db/schema";
import { getEffectiveSettings } from "@/lib/engine/presets";
import { TF_MS, type Timeframe } from "@/lib/config";
import { getProvider } from "@/lib/providers";
import { roundTripCostPct, stopNow } from "@/lib/engine/trade";
import { planOf, stateOf } from "@/lib/engine/validity";
import { smcSeries, type SmcSettings } from "@/lib/indicators/smc";
import { vuManChuSeries } from "@/lib/indicators/wavetrend";
import { asiSeries } from "@/lib/indicators/asi";
import { macdSeries } from "@/lib/indicators/macd";
import { atrSeries, closes, ema } from "@/lib/indicators/core";

export const dynamic = "force-dynamic";
export const maxDuration = 120;

type Row = typeof candlesTable.$inferSelect;

function toCandle(r: Row) {
  return {
    openTimeMs: Number(r.openTimeMs),
    closeTimeMs: Number(r.closeTimeMs),
    open: r.open,
    high: r.high,
    low: r.low,
    close: r.close,
    volume: r.volume,
    turnover: r.turnover,
  };
}

/**
 * SIGNAL AT DETECTION — historical replay.
 *
 * Returns the candles AROUND the recorded `candleOpenTimeMs`, the indicator values
 * computed at that exact bar (no recalculation with today's data, no lookahead:
 * every series value is taken at index `signalIndex` computed from the bar time),
 * the recorded levels and the subsequent price movement that produced the outcome.
 *
 * This is the "Signal at Detection" view. The "Current Market Analysis" view is
 * served by /api/analysis/[symbol].
 */
export async function GET(req: Request, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  const url = new URL(req.url);
  const before = Math.min(300, Number(url.searchParams.get("before") ?? 60));
  const after = Math.min(400, Number(url.searchParams.get("after") ?? 80));

  const rows = await db.select().from(signals).where(eq(signals.signalId, id)).limit(1);
  if (!rows.length) return NextResponse.json({ error: `Signal ${id} not found` }, { status: 404 });
  const sig = rows[0];
  const settings = await getEffectiveSettings();

  const tf = sig.entryTf as Timeframe;
  const step = TF_MS[tf];
  const signalOpenMs = Number(sig.candleOpenTimeMs);
  const inst = await db.select().from(instruments).where(eq(instruments.symbol, sig.symbol)).limit(1);
  const tickSize = inst[0]?.tickSize ?? 0.0001;

  // As many earlier candles as the scanner had, so EMA200 and structure match what it saw.
  const history = settings.candlesPerTimeframe[tf];
  const fromMs = signalOpenMs - (history - 1) * step;
  const toMs = signalOpenMs + after * step;
  let dbRows = await db
    .select()
    .from(candlesTable)
    .where(
      and(eq(candlesTable.symbol, sig.symbol), eq(candlesTable.tf, tf), gte(candlesTable.openTimeMs, fromMs), lte(candlesTable.openTimeMs, toMs)),
    )
    .orderBy(candlesTable.openTimeMs);

  if (dbRows.length < settings.confluence.emaWarmupBars) {
    // backfill from the exchange (persisted for reproducibility)
    try {
      const provider = await getProvider();
      const fetched = await provider.getKlines({ symbol: sig.symbol, tf, startMs: fromMs, endMs: Math.max(toMs, Date.now()), limit: history });
      if (fetched.length) {
        await db
          .insert(candlesTable)
          .values(
            fetched.map((c) => ({
              symbol: sig.symbol,
              tf,
              openTimeMs: c.openTimeMs,
              closeTimeMs: c.closeTimeMs,
              open: c.open,
              high: c.high,
              low: c.low,
              close: c.close,
              volume: c.volume,
              turnover: c.turnover,
              provider: provider.id,
            })),
          )
          .onConflictDoNothing({ target: [candlesTable.symbol, candlesTable.tf, candlesTable.openTimeMs] });
        dbRows = await db
          .select()
          .from(candlesTable)
          .where(
            and(
              eq(candlesTable.symbol, sig.symbol),
              eq(candlesTable.tf, tf),
              gte(candlesTable.openTimeMs, fromMs),
              lte(candlesTable.openTimeMs, toMs),
            ),
          )
          .orderBy(candlesTable.openTimeMs);
      }
    } catch (err) {
      return NextResponse.json({ error: `DATA UNAVAILABLE: ${(err as Error).message}` }, { status: 503 });
    }
  }

  const candles = dbRows.map(toCandle).filter((c) => c.closeTimeMs <= Date.now());
  if (candles.length < 30) {
    return NextResponse.json({ error: "Not enough candles are stored around this signal." }, { status: 503 });
  }
  const signalIndex = candles.findIndex((c) => c.openTimeMs === signalOpenMs);
  if (signalIndex < 0) {
    return NextResponse.json({ error: "The signal candle is no longer available." }, { status: 503 });
  }

  // ---- indicators over the window (values read AT the signal bar => no lookahead) ----
  const c = closes(candles);
  const emaSeries = ema(c, settings.emaPeriod);
  const atrSeries_ = atrSeries(
    candles.map((x) => x.high),
    candles.map((x) => x.low),
    c,
    settings.atrPeriod,
  );
  const smc = smcSeries(candles, { ...settings.smc, emaLength: settings.emaPeriod, tp1Atr: 1, tp2Atr: 2, tp3Atr: 3 } as SmcSettings);
  const vmc = vuManChuSeries(candles, settings.vuManChu);
  const asi = asiSeries(candles, settings.asi);
  const macd = macdSeries(candles, { ...settings.macd, signalMa: "sma" });

  const i = signalIndex;
  const at = <T,>(arr: T[]): T | undefined => arr[i];
  // The chart shows only the stretch around the signal.
  const first = Math.max(0, i - before);
  const points = (values: number[]) =>
    values
      .map((value, idx) => ({ time: Math.floor(candles[idx].openTimeMs / 1000), value }))
      .slice(first)
      .filter((p) => Number.isFinite(p.value));

  const smcZones = smc.zones.filter((z) => z.barIndex <= i && z.barIndex >= first).slice(-14);
  const smcEvents = smc.events.filter((e) => e.barIndex <= i && e.barIndex >= first).slice(-24);

  const subsequent = candles.slice(i + 1, i + after + 1);
  const maxHigh = subsequent.length ? Math.max(...subsequent.map((x) => x.high)) : null;
  const minLow = subsequent.length ? Math.min(...subsequent.map((x) => x.low)) : null;
  const maxFavR =
    maxHigh !== null && sig.entryPrice
      ? sig.direction === "LONG"
        ? (maxHigh - sig.entryPrice) / Math.abs(sig.entryPrice - sig.stopLoss)
        : (sig.entryPrice - minLow!) / Math.abs(sig.entryPrice - sig.stopLoss)
      : null;
  const maxAdvR =
    minLow !== null && sig.entryPrice
      ? sig.direction === "LONG"
        ? (sig.entryPrice - minLow) / Math.abs(sig.entryPrice - sig.stopLoss)
        : (maxHigh! - sig.entryPrice) / Math.abs(sig.entryPrice - sig.stopLoss)
      : null;

  const state = stateOf(sig);
  return NextResponse.json({
    stopNow: state.phase === "OPEN" ? stopNow(planOf(sig, settings), state) : null,
    costPct: roundTripCostPct(settings),
    signal: {
      ...sig,
      candleOpenTimeMs: String(sig.candleOpenTimeMs),
      detectedAt: sig.detectedAt,
      confirmedAt: sig.confirmedAt,
      lastUpdatedAt: sig.lastUpdatedAt,
    },
    chart: {
      tf,
      tfMs: step,
      signalIndex: i - first,
      signalOpenTimeMs: signalOpenMs,
      tickSize,
      provider: dbRows[0]?.provider ?? sig.exchange,
      candles: candles.map((x, idx) => ({
        time: Math.floor(x.openTimeMs / 1000),
        openTimeMs: x.openTimeMs,
        closeTimeMs: x.closeTimeMs,
        open: x.open,
        high: x.high,
        low: x.low,
        close: x.close,
        volume: x.volume,
        isSignalBar: idx === i,
        isAfterSignal: idx > i,
      })).slice(first),
      ema200: points(emaSeries),
      zones: smcZones,
      events: smcEvents.map((e) => ({ kind: e.kind, side: e.side, time: Math.floor(e.openTimeMs / 1000), price: e.price })),
    },
    indicatorsAtDetection: {
      candleOpenTimeMs: signalOpenMs,
      candleCloseTimeMs: candles[i].closeTimeMs,
      close: candles[i].close,
      open: candles[i].open,
      high: candles[i].high,
      low: candles[i].low,
      volume: candles[i].volume,
      ema200: { value: at(emaSeries) ?? null, above: (at(emaSeries) ?? NaN) < candles[i].close },
      atr: { value: at(atrSeries_) ?? null, pctOfPrice: ((at(atrSeries_) ?? NaN) / candles[i].close) * 100 },
      smc: {
        direction: smc.marketTrend[i] === 1 ? "BULLISH" : smc.marketTrend[i] === -1 ? "BEARISH" : "NEUTRAL",
        marketTrend: smc.marketTrend[i],
        bullBOS: smc.bullBOS[i],
        bearBOS: smc.bearBOS[i],
        bullCHoCH: smc.bullCHoCH[i],
        bearCHoCH: smc.bearCHoCH[i],
        bullSweep: smc.bullSweep[i],
        bearSweep: smc.bearSweep[i],
        bullSweepActive: smc.bullSweepActive[i],
        bearSweepActive: smc.bearSweepActive[i],
        bullDisplacement: smc.bullDisplacement[i],
        bearDisplacement: smc.bearDisplacement[i],
        lastSwingHigh: at(smc.lastSwingHigh) ?? null,
        lastSwingLow: at(smc.lastSwingLow) ?? null,
        buySignal: smc.buySignal[i],
        sellSignal: smc.sellSignal[i],
        events: smcEvents,
        zones: smcZones,
      },
      vuManChu: {
        wt1: at(vmc.wt1) ?? null,
        wt2: at(vmc.wt2) ?? null,
        wtVwap: at(vmc.wtVwap) ?? null,
        oversold: vmc.wtOversold[i],
        overbought: vmc.wtOverbought[i],
        crossUp: vmc.wtCrossUp[i],
        crossDown: vmc.wtCrossDown[i],
        bullishDivergence: vmc.buySignalDiv[i],
        bearishDivergence: vmc.sellSignalDiv[i],
        goldBuy: vmc.goldBuy[i],
        rsi: at(vmc.rsi) ?? null,
        rsiMFI: at(vmc.rsiMFI) ?? null,
        stochK: at(vmc.stochK) ?? null,
        stochD: at(vmc.stochD) ?? null,
        wt1Series: points(vmc.wt1),
        wt2Series: points(vmc.wt2),
      },
      asi: {
        si: at(asi.si) ?? null,
        asi: at(asi.asi) ?? null,
        asiSmooth: at(asi.asiSmooth) ?? null,
        series: points(asi.asiSmooth),
      },
      macd: {
        macd: at(macd.macd) ?? null,
        signal: at(macd.signal) ?? null,
        histogram: at(macd.hist) ?? null,
        crossUp: macd.crossUp[i],
        crossDown: macd.crossDown[i],
        macdSeries: points(macd.macd),
        signalSeries: points(macd.signal),
        histSeries: points(macd.hist),
      },
    },
    outcome: {
      status: sig.status,
      exitReason: sig.exitReason,
      exitPrice: sig.exitPrice,
      realizedR: sig.realizedR,
      maxFavorableR: sig.maxFavorableR ?? maxFavR,
      maxAdverseR: sig.maxAdverseR ?? maxAdvR,
      barsAfterSignal: subsequent.length,
      subsequentHigh: maxHigh,
      subsequentLow: minLow,
      subsequentClose: subsequent.length ? subsequent[subsequent.length - 1].close : null,
    },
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
    },
  });
}

export async function HEAD(_req: Request, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  const rows = await db.select({ id: signals.id }).from(signals).where(eq(signals.signalId, id)).limit(1);
  return new Response(null, { status: rows.length ? 200 : 404 });
}
