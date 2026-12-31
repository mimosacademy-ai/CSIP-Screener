/** Loads the closed candles needed by the BTC guard; the calculation itself is pure in btc.ts. */
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { paperTrades, signals } from "@/db/schema";
import { ALL_TIMEFRAMES, type AppSettings, type Direction, type Timeframe } from "@/lib/config";
import { marketOf } from "@/lib/markets";
import type { Candle } from "@/lib/providers/types";
import { BTC_SYMBOL, btcCorrelationGuard, type BtcCorrelationGuard, type BtcPortfolioPosition } from "./btc";
import { getCandles } from "./candles";

export type BtcGuardRequest = {
  symbol: string;
  direction: Direction;
  tf: Timeframe;
  signalCloseMs: number;
  settings: AppSettings;
  provider: string;
  candidateNotional: number;
  equity: number;
};

const unavailable = (reason: string): BtcCorrelationGuard => ({
  decision: "INSUFFICIENT_DATA", reason,
  correlation: null, samples: 0, alignment: null, projectedBtcBeta: 0, btcExposurePct: null,
});

/**
 * Evaluate the guard at a signal's closed candle. Only OPEN paper rows count;
 * planned/waiting rows are not positions yet. A position opened after the
 * candidate candle uses its own opening time as the upper boundary.
 */
export async function evaluateBtcGuard(request: BtcGuardRequest): Promise<BtcCorrelationGuard> {
  const { symbol, direction, tf, signalCloseMs, settings, provider } = request;
  if (!settings.risk.btcCorrelation.enabled || symbol === BTC_SYMBOL || marketOf(symbol) !== "crypto") {
    return btcCorrelationGuard({
      symbol, direction, tf, signalCloseMs, settings,
      assetCandles: [], btcCandles: [], candidateNotional: request.candidateNotional, equity: request.equity,
    });
  }

  try {
    const read = async (symbol: string, timeframe: Timeframe) => {
      const result = await getCandles(symbol, timeframe, settings.candlesPerTimeframe[timeframe], { persist: false });
      if (result.provider !== provider) throw new Error(`${symbol}/${timeframe} candles came from ${result.provider}, not ${provider}`);
      return result.candles;
    };
    const [assetCandles, btcCandles] = await Promise.all([read(symbol, tf), read(BTC_SYMBOL, tf)]);
    const open = await db
      .select({
        symbol: paperTrades.symbol, direction: paperTrades.direction, quantity: paperTrades.quantity,
        fillPrice: paperTrades.fillPrice, openedAt: paperTrades.openedAt,
        tf: signals.entryTf, provider: signals.provider, exchange: signals.exchange,
      })
      .from(paperTrades)
      .innerJoin(signals, eq(paperTrades.signalId, signals.signalId))
      .where(eq(paperTrades.status, "OPEN"));

    const portfolio: BtcPortfolioPosition[] = [];
    const btcByFrame = new Map<Timeframe, Candle[]>([[tf, btcCandles]]);
    for (const row of open) {
      const positionProvider = row.provider ?? row.exchange;
      if (positionProvider !== provider) throw new Error(`Open position ${row.symbol} uses ${positionProvider}, not ${provider}`);
      if (!ALL_TIMEFRAMES.includes(row.tf as Timeframe) || (row.direction !== "LONG" && row.direction !== "SHORT")) {
        throw new Error(`Open position ${row.symbol} has an invalid timeframe or direction`);
      }
      const fillPrice = row.fillPrice;
      const openedAt = row.openedAt;
      if (!(row.quantity > 0) || !(fillPrice !== null && fillPrice > 0) || !openedAt) throw new Error(`Open position ${row.symbol} has no usable fill or quantity`);
      const positionTf = row.tf as Timeframe;
      let positionBtc = btcByFrame.get(positionTf);
      if (!positionBtc) {
        positionBtc = await read(BTC_SYMBOL, positionTf);
        btcByFrame.set(positionTf, positionBtc);
      }
      const positionAsset = positionTf === tf && row.symbol === symbol ? assetCandles : await read(row.symbol, positionTf);
      const openedMs = openedAt.getTime();
      portfolio.push({
        symbol: row.symbol, direction: row.direction, notional: fillPrice * row.quantity, tf: positionTf,
        assetCandles: positionAsset, btcCandles: positionBtc,
        signalCloseMs: Math.max(signalCloseMs, openedMs),
      });
    }
    return btcCorrelationGuard({
      symbol, direction, tf, signalCloseMs, settings, assetCandles, btcCandles,
      candidateNotional: request.candidateNotional, equity: request.equity, portfolio,
    });
  } catch (err) {
    return unavailable(`BTC guard data is unavailable: ${(err as Error).message}`);
  }
}
