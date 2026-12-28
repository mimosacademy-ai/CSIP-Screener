/**
 * Whether a signal goes with or against Bitcoin.
 *
 * This is a label only: it never blocks a signal and never changes its score.
 * Bitcoin's direction is the side of EMA200 it closed on, on the signal's own
 * timeframe and at the signal's own candle.
 */
import type { AppSettings, Direction } from "@/lib/config";
import type { CandleLike } from "@/lib/indicators/core";
import { marketOf } from "@/lib/markets";
import { htfSideLookup } from "./replay";

export const BTC_SYMBOL = "BTCUSDT";
export type BtcAlignment = "WITH" | "AGAINST";

/** Null for Bitcoin itself, for shares and commodities, and whenever Bitcoin's candle or EMA200 is not available. */
export function btcAlignment(
  symbol: string,
  direction: Direction,
  btcCandles: CandleLike[],
  signalCloseMs: number,
  s: AppSettings,
): BtcAlignment | null {
  if (symbol === BTC_SYMBOL || marketOf(symbol) !== "crypto" || !btcCandles.some((c) => c.closeTimeMs === signalCloseMs)) return null;
  const side = htfSideLookup(btcCandles, s)(signalCloseMs);
  if (side === 0) return null;
  return side > 0 === (direction === "LONG") ? "WITH" : "AGAINST";
}
