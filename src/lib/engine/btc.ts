/** Bitcoin alignment and a closed-candle portfolio correlation guard. */
import { TF_MS, type AppSettings, type Direction, type Timeframe } from "@/lib/config";
import type { CandleLike } from "@/lib/indicators/core";
import { marketOf } from "@/lib/markets";
import { htfSideLookup } from "./replay";

export const BTC_SYMBOL = "BTCUSDT";
export type BtcAlignment = "WITH" | "AGAINST";

/**
 * Whether a signal goes with or against Bitcoin. This remains a label: the
 * separate guard below is what can hold a signal back.
 *
 * Bitcoin's direction is the side of EMA200 it closed on, on the signal's own
 * timeframe and at the signal's own candle. Future and forming bars are ignored.
 */
export function btcAlignment(
  symbol: string,
  direction: Direction,
  btcCandles: CandleLike[],
  signalCloseMs: number,
  s: AppSettings,
): BtcAlignment | null {
  if (symbol === BTC_SYMBOL || marketOf(symbol) !== "crypto") return null;
  const closed = btcCandles
    .filter((c) => !c.inProgress && c.closeTimeMs <= signalCloseMs)
    .sort((a, b) => a.openTimeMs - b.openTimeMs);
  if (!closed.some((c) => c.closeTimeMs === signalCloseMs)) return null;
  const side = htfSideLookup(closed, s)(signalCloseMs);
  if (side === 0) return null;
  return side > 0 === (direction === "LONG") ? "WITH" : "AGAINST";
}

export type BtcPortfolioPosition = {
  symbol: string;
  direction: Direction;
  notional: number;
  tf: Timeframe;
  /** Optional upper bound when a position opened after the candidate candle. */
  signalCloseMs?: number;
  assetCandles: CandleLike[];
  btcCandles: CandleLike[];
};

export type BtcCorrelationGuardInput = {
  symbol: string;
  direction: Direction;
  tf: Timeframe;
  assetCandles: CandleLike[];
  btcCandles: CandleLike[];
  signalCloseMs: number;
  settings: AppSettings;
  /** Open paper positions, with their own closed candles for the same measurement. */
  portfolio?: BtcPortfolioPosition[];
  candidateNotional: number;
  equity: number;
};

export type BtcCorrelationGuard = {
  decision: "ALLOW" | "VETO" | "INSUFFICIENT_DATA" | "NOT_APPLICABLE";
  reason: string;
  correlation: number | null;
  samples: number;
  alignment: BtcAlignment | null;
  /** Net signed BTC beta after adding the candidate and every open position. */
  projectedBtcBeta: number;
  /** Same-direction BTC beta, as a percentage of account equity. */
  btcExposurePct: number | null;
};

type ReturnPair = { asset: number; btc: number };

/**
 * Pearson correlation of adjacent closed-candle returns. Exact open-time
 * alignment and a uniform, expected interval are required; otherwise there is
 * no number. `signalCloseMs` is a hard boundary, never a request for more data.
 */
export function closedReturnCorrelation(
  assetCandles: readonly CandleLike[],
  btcCandles: readonly CandleLike[],
  signalCloseMs: number,
  lookbackBars: number,
  intervalMs?: number,
): { correlation: number | null; samples: number } {
  const asset = new Map(assetCandles.filter((c) => c.closeTimeMs <= signalCloseMs && !c.inProgress).map((c) => [c.openTimeMs, c] as const));
  const btc = new Map(btcCandles.filter((c) => c.closeTimeMs <= signalCloseMs && !c.inProgress).map((c) => [c.openTimeMs, c] as const));
  const times = [...asset.keys()].filter((t) => btc.has(t)).sort((a, b) => a - b).slice(-Math.max(2, lookbackBars));
  if (times.length < 2) return { correlation: null, samples: 0 };
  const step = times[1] - times[0];
  if (!(step > 0) || (intervalMs !== undefined && step !== intervalMs) || times.slice(1).some((t, i) => t - times[i] !== step)) {
    return { correlation: null, samples: 0 };
  }
  const pairs: ReturnPair[] = [];
  for (let i = 1; i < times.length; i++) {
    const a0 = asset.get(times[i - 1]), a1 = asset.get(times[i]);
    const b0 = btc.get(times[i - 1]), b1 = btc.get(times[i]);
    if (!a0 || !a1 || !b0 || !b1 || !(a0.close > 0) || !(b0.close > 0)) return { correlation: null, samples: 0 };
    pairs.push({ asset: a1.close / a0.close - 1, btc: b1.close / b0.close - 1 });
  }
  const samples = pairs.length;
  if (samples < 2) return { correlation: null, samples };
  const mean = (key: "asset" | "btc") => pairs.reduce((sum, p) => sum + p[key], 0) / samples;
  const ma = mean("asset"), mb = mean("btc");
  let covariance = 0, va = 0, vb = 0;
  for (const p of pairs) {
    const a = p.asset - ma, b = p.btc - mb;
    covariance += a * b; va += a * a; vb += b * b;
  }
  if (!(va > 0) || !(vb > 0)) return { correlation: null, samples };
  return { correlation: covariance / Math.sqrt(va * vb), samples };
}

const directionSign = (direction: Direction) => direction === "LONG" ? 1 : -1;
const insufficient = (reason: string, base: Partial<BtcCorrelationGuard>): BtcCorrelationGuard => ({
  decision: "INSUFFICIENT_DATA", reason, correlation: null, samples: 0, alignment: null,
  projectedBtcBeta: 0, btcExposurePct: null, ...base,
});

/**
 * BTC alignment plus portfolio beta. A low correlation, an against-BTC setup,
 * missing/misaligned data, or excessive same-direction beta vetoes the candidate.
 * Opposite-beta positions remain in the net signed beta but do not reduce the
 * same-direction exposure used for the cap. No AI grade is used here.
 */
export function btcCorrelationGuard(input: BtcCorrelationGuardInput): BtcCorrelationGuard {
  const { symbol, direction, tf, assetCandles, btcCandles, signalCloseMs, settings } = input;
  const config = settings.risk.btcCorrelation;
  const base = { correlation: null, samples: 0, alignment: null, projectedBtcBeta: 0, btcExposurePct: null } as const;
  if (!config.enabled) return { ...base, decision: "ALLOW", reason: "BTC correlation guard is disabled" };
  if (symbol === BTC_SYMBOL || marketOf(symbol) !== "crypto") return { ...base, decision: "NOT_APPLICABLE", reason: "BTC guard does not apply to this instrument" };
  if (!(input.candidateNotional > 0) || !(input.equity > 0)) return insufficient("Candidate notional and account equity must be positive", base);

  const intervalMs = TF_MS[tf];
  const measured = closedReturnCorrelation(assetCandles, btcCandles, signalCloseMs, config.lookbackBars, intervalMs);
  const alignment = btcAlignment(symbol, direction, btcCandles, signalCloseMs, settings);
  if (measured.correlation === null || !Number.isFinite(measured.correlation) || measured.samples < config.minSamples || !alignment) {
    return insufficient("Not enough aligned closed returns or BTC alignment data", { ...base, correlation: measured.correlation, samples: measured.samples, alignment });
  }
  if (measured.correlation < config.minCorrelation) {
    return { ...base, correlation: measured.correlation, samples: measured.samples, alignment, decision: "VETO", reason: `BTC correlation ${measured.correlation.toFixed(3)} is below ${config.minCorrelation}` };
  }
  if (alignment === "AGAINST") {
    return { ...base, correlation: measured.correlation, samples: measured.samples, alignment, decision: "VETO", reason: "Candidate is against Bitcoin's closed-candle EMA200 alignment" };
  }

  const candidateBeta = input.candidateNotional * measured.correlation * directionSign(direction);
  let projectedBtcBeta = candidateBeta;
  let sameDirectionBeta = Math.abs(candidateBeta);
  for (const position of input.portfolio ?? []) {
    const positionCloseMs = position.signalCloseMs ?? signalCloseMs;
    const own = position.symbol === BTC_SYMBOL
      ? closedReturnCorrelation(position.btcCandles, position.btcCandles, positionCloseMs, config.lookbackBars, TF_MS[position.tf])
      : closedReturnCorrelation(position.assetCandles, position.btcCandles, positionCloseMs, config.lookbackBars, TF_MS[position.tf]);
    if (own.correlation === null || !Number.isFinite(own.correlation) || own.samples < config.minSamples || !(position.notional > 0)) {
      return insufficient(`Portfolio position ${position.symbol} lacks enough aligned BTC-return data`, { ...base, correlation: measured.correlation, samples: measured.samples, alignment, projectedBtcBeta });
    }
    const beta = position.notional * own.correlation * directionSign(position.direction);
    projectedBtcBeta += beta;
    // Only beta in the candidate's direction consumes the same-direction cap.
    if (Math.sign(beta) === Math.sign(candidateBeta) || beta === 0) sameDirectionBeta += Math.abs(beta);
  }
  const exposurePct = sameDirectionBeta / input.equity * 100;
  if (!Number.isFinite(exposurePct) || exposurePct > config.maxCorrelatedExposurePct) {
    return { ...base, correlation: measured.correlation, samples: measured.samples, alignment, projectedBtcBeta, btcExposurePct: exposurePct, decision: "VETO", reason: `Projected same-direction BTC exposure ${Number.isFinite(exposurePct) ? exposurePct.toFixed(2) + "%" : "is unknown"} exceeds the ${config.maxCorrelatedExposurePct}% cap` };
  }
  return {
    decision: "ALLOW", reason: "BTC correlation and portfolio exposure passed",
    correlation: measured.correlation, samples: measured.samples, alignment,
    projectedBtcBeta, btcExposurePct: exposurePct,
  };
}
