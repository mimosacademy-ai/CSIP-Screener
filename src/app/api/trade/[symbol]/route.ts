import { NextResponse } from "next/server";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { instruments } from "@/db/schema";
import { getCandles } from "@/lib/engine/candles";
import { getEffectiveSettings } from "@/lib/engine/presets";
import { roundTripCostPct } from "@/lib/engine/trade";
import { atrSeries, closes, ema, highs, lows } from "@/lib/indicators/core";
import { getProvider } from "@/lib/providers";
import type { Candle } from "@/lib/providers/types";

export const dynamic = "force-dynamic";

const FRAMES = ["15m", "1h", "4h"] as const;
type Frame = (typeof FRAMES)[number];
const SHOWN = 160;

/**
 * What the trade page needs beside the price stream: closed candles, the candle that is still open, and the
 * order book. Everything comes from the exchange in use now. No order can be placed through it.
 */
export async function GET(req: Request, ctx: { params: Promise<{ symbol: string }> }) {
  const symbol = (await ctx.params).symbol.toUpperCase();
  const asked = new URL(req.url).searchParams.get("tf");
  if (asked !== null && !FRAMES.includes(asked as Frame)) {
    return NextResponse.json({ error: `Unsupported trade timeframe: ${asked}` }, { status: 400 });
  }
  const tf = (asked ?? "15m") as Frame;
  const [inst] = await db.select().from(instruments).where(eq(instruments.symbol, symbol)).limit(1);
  if (!inst) return NextResponse.json({ error: `Pair ${symbol} is not followed` }, { status: 404 });

  try {
    const [settings, provider] = await Promise.all([getEffectiveSettings(), getProvider()]);
    const [series, newest, flow] = await Promise.all([
      // The same window as the scan, so EMA200 is the same number everywhere.
      getCandles(symbol, tf, settings.candlesPerTimeframe[tf]),
      provider.getKlines({ symbol, tf, limit: 2 }).catch((): Candle[] => []),
      provider.getFlow?.(symbol).catch(() => null) ?? null,
    ]);
    // The exchange changed in between: candles of two markets are never joined.
    if (series.provider !== provider.id) return NextResponse.json({ error: "The data source is changing. Try again in a moment." }, { status: 503 });
    const closed = series.candles;
    const averages = ema(closes(closed), settings.emaPeriod);
    const atr = atrSeries(highs(closed), lows(closed), closes(closed), settings.atrPeriod).at(-1) ?? NaN;
    const lastOpen = closed.at(-1)?.openTimeMs ?? 0;
    const known = (v: number | undefined) => (v !== undefined && Number.isFinite(v) ? v : null);
    const bar = (c: Candle) => ({ time: c.openTimeMs / 1000, open: c.open, high: c.high, low: c.low, close: c.close });
    return NextResponse.json({
      symbol, tf, provider: provider.id, tickSize: inst.tickSize, stale: series.stale,
      bars: [...closed.slice(-SHOWN), ...newest.filter((c) => c.openTimeMs > lastOpen)].map(bar),
      ema: closed.slice(-SHOWN).flatMap((c, i, all) => {
        const value = averages[closed.length - all.length + i];
        return Number.isFinite(value) ? [{ time: c.openTimeMs / 1000, value }] : [];
      }),
      ema200: known(averages.at(-1)), atr: known(atr),
      costPct: roundTripCostPct(settings), maxSpreadPct: settings.maxSpreadPct,
      spreadPct: flow?.spreadPct ?? null, fundingRate: flow?.fundingRate ?? null,
    });
  } catch (err) {
    return NextResponse.json({ error: `Market data could not be read: ${(err as Error).message}` }, { status: 502 });
  }
}
