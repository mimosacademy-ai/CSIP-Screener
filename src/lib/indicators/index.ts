/**
 * Unified six-component analysis for one timeframe on confirmed candles.
 * Components: Ultimate SMC, VuManChu Cipher B, EMA200, ASI(10), MACD, ATR(14).
 * ATR never decides direction; it only supplies volatility context.
 */
import { type CandleLike, atrSeries, closes, ema, isNum } from "./core";
import type { IndicatorSet } from "./adapters";
import { analyzeAsi, type AsiSettings } from "./asi";
import { analyzeMacd, type MacdSettings } from "./macd";
import { analyzeSmc, structuralStopLoss, type SmcSettings, type SmcSnapshot } from "./smc";
import { analyzeVuManChu, type VuManChuSettings } from "./wavetrend";

export type TimeframeAnalysisInput = {
  tf: string;
  candles: CandleLike[];
  smc: SmcSettings;
  vuManChu: VuManChuSettings;
  asi: AsiSettings;
  macd: MacdSettings;
  atrPeriod: number;
  emaPeriod: number;
  /** The same indicators over the same candles, when they are computed already. */
  ready?: IndicatorSet;
};

export function analyzeTimeframe(input: TimeframeAnalysisInput) {
  const { candles, tf, ready } = input;
  const c = closes(candles);
  const atr = ready?.atr ?? atrSeries(
    candles.map((x) => x.high),
    candles.map((x) => x.low),
    c,
    input.atrPeriod,
  );
  const emaArr = ready?.ema ?? ema(c, input.emaPeriod);
  const i = candles.length - 1;

  const smc: SmcSnapshot = analyzeSmc(candles, input.smc, ready?.smc);
  const vmc = analyzeVuManChu(candles, input.vuManChu, ready?.vmc);
  const asi = analyzeAsi(candles, input.asi, ready?.asi);
  const macd = analyzeMacd(candles, input.macd, ready?.macd);

  const emaVal = emaArr[i];
  const closeVal = c[i];
  const emaAbove = isNum(emaVal) && isNum(closeVal) ? closeVal > emaVal : false;
  const emaBelow = isNum(emaVal) && isNum(closeVal) ? closeVal < emaVal : false;
  const emaSlope = (() => {
    const back = emaArr[Math.max(0, i - 10)];
    if (!isNum(emaVal) || !isNum(back)) return null;
    return ((emaVal - back) / Math.abs(back)) * 100;
  })();
  const emaDirection = !isNum(emaVal) ? "NO_DATA" : emaAbove ? "BULLISH" : emaBelow ? "BEARISH" : "NEUTRAL";

  const atrVal = atr[i];
  const atrPct = isNum(atrVal) && closeVal > 0 ? (atrVal / closeVal) * 100 : NaN;

  const lastCloseTimeMs = candles[i].closeTimeMs;

  return {
    tf,
    openTimeMs: candles[i].openTimeMs,
    closeTimeMs: lastCloseTimeMs,
    close: closeVal,
    open: candles[i].open,
    high: candles[i].high,
    low: candles[i].low,
    volume: candles[i].volume,
    bars: candles.length,
    ema200: {
      value: emaVal,
      direction: emaDirection,
      above: emaAbove,
      below: emaBelow,
      slopePct: emaSlope,
      distancePct: isNum(emaVal) && closeVal > 0 ? ((closeVal - emaVal) / emaVal) * 100 : null,
    },
    atr: {
      value: atrVal,
      period: input.atrPeriod,
      pctOfPrice: atrPct,
    },
    smc,
    vuManChu: vmc,
    asi,
    macd,
  };
}

export type TfAnalysis = ReturnType<typeof analyzeTimeframe>;

export { structuralStopLoss, atrSeries, ema, closes, isNum };
export type { SmcSettings, VuManChuSettings, AsiSettings, MacdSettings };
