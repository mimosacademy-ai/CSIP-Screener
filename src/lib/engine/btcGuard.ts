/** Loads the closed candles needed by the BTC guard; the calculation itself is pure in btc.ts. */
import { ALL_TIMEFRAMES, type AppSettings, type Direction, type Timeframe } from "@/lib/config";
import { marketOf } from "@/lib/markets";
import type { Candle } from "@/lib/providers/types";
import { BTC_SYMBOL, btcCorrelationGuard, type BtcCorrelationGuard, type BtcPortfolioPosition } from "./btc";
import { getCandles } from "./candles";
import { readAccountCommitments, type PaperCommitment } from "./paper";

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

type MarketRequest = Omit<BtcGuardRequest, "candidateNotional" | "equity">;
const candleKey = (symbol: string, tf: string) => `${symbol}/${tf}`;
const enabled = ({ settings, symbol }: MarketRequest) => settings.risk.btcCorrelation.enabled && symbol !== BTC_SYMBOL && marketOf(symbol) === "crypto";
const unavailable = (reason: string): BtcCorrelationGuard => ({
  decision: "INSUFFICIENT_DATA", reason, correlation: null, samples: 0, alignment: null,
  projectedBtcBeta: 0, btcExposurePct: null,
});

/** Prefetch only market data. Rows observed here are a hint, never account authority. */
export async function prepareBtcGuard(request: MarketRequest, rows: readonly PaperCommitment[]): Promise<ReadonlyMap<string, Candle[]>> {
  const history = new Map<string, Candle[]>();
  if (!enabled(request)) return history;
  const wanted = new Map<string, [string, Timeframe]>();
  const add = (symbol: string, tf: Timeframe) => wanted.set(candleKey(symbol, tf), [symbol, tf]);
  add(request.symbol, request.tf);
  add(BTC_SYMBOL, request.tf);
  for (const row of rows) {
    if (row.paperStatus !== "OPEN" || (row.provider ?? row.exchange) !== request.provider || !ALL_TIMEFRAMES.includes(row.tf as Timeframe)) continue;
    const tf = row.tf as Timeframe;
    add(row.symbol, tf);
    add(BTC_SYMBOL, tf);
  }
  await Promise.all([...wanted].map(async ([key, [symbol, tf]]) => {
    try {
      const result = await getCandles(symbol, tf, request.settings.candlesPerTimeframe[tf], { persist: false });
      if (result.provider === request.provider) history.set(key, result.candles);
    } catch {
      // Missing evidence is checked against the authoritative set of open rows.
    }
  }));
  return history;
}

/** Evaluate against actual OPEN paper positions, not the prefetched account snapshot. */
export function evaluatePreparedBtcGuard(request: BtcGuardRequest, history: ReadonlyMap<string, Candle[]>, rows: readonly PaperCommitment[]): BtcCorrelationGuard {
  if (!enabled(request)) return btcCorrelationGuard({ ...request, assetCandles: [], btcCandles: [] });
  try {
    const read = (symbol: string, tf: Timeframe) => {
      const candles = history.get(candleKey(symbol, tf));
      if (!candles) throw new Error(`No ${request.provider} history for ${symbol}/${tf}`);
      return candles;
    };
    const portfolio: BtcPortfolioPosition[] = [];
    for (const row of rows) {
      if (row.paperStatus !== "OPEN") continue;
      const provider = row.provider ?? row.exchange;
      if (provider !== request.provider) throw new Error(`Open position ${row.symbol} uses ${provider}, not ${request.provider}`);
      if (!ALL_TIMEFRAMES.includes(row.tf as Timeframe) || (row.paperDirection !== "LONG" && row.paperDirection !== "SHORT")) {
        throw new Error(`Open position ${row.symbol} has an invalid timeframe or direction`);
      }
      if (!(row.quantity !== null && row.quantity > 0) || !(row.fillPrice !== null && row.fillPrice > 0) || !row.openedAt) {
        throw new Error(`Open position ${row.symbol} has no usable fill or quantity`);
      }
      const tf = row.tf as Timeframe;
      portfolio.push({
        symbol: row.symbol, direction: row.paperDirection, notional: row.fillPrice * row.quantity, tf,
        assetCandles: read(row.symbol, tf), btcCandles: read(BTC_SYMBOL, tf),
        signalCloseMs: Math.max(request.signalCloseMs, row.openedAt.getTime()),
      });
    }
    return btcCorrelationGuard({ ...request, assetCandles: read(request.symbol, request.tf), btcCandles: read(BTC_SYMBOL, request.tf), portfolio });
  } catch (err) {
    return unavailable(`BTC guard data is unavailable: ${(err as Error).message}`);
  }
}

/** Preliminary panel check. Publication re-evaluates under the paper account lock. */
export async function evaluateBtcGuard(request: BtcGuardRequest): Promise<BtcCorrelationGuard> {
  try {
    const rows = enabled(request) ? await readAccountCommitments() : [];
    return evaluatePreparedBtcGuard(request, await prepareBtcGuard(request, rows), rows);
  } catch (err) {
    return unavailable(`BTC guard data is unavailable: ${(err as Error).message}`);
  }
}
