/**
 * One interface for every indicator the strategy reads. A new indicator is one more entry
 * here with a pure `compute`: closed candles and settings in, one value per candle out.
 */
import type { AppSettings } from "@/lib/config";
import { type AsiSeries, asiSeries } from "./asi";
import { atrSeries, type CandleLike, closes, ema, highs, lows } from "./core";
import { type MacdSeries, macdSeries } from "./macd";
import { type SmcSeries, smcSeries } from "./smc";
import { type VuManChuSeries, vuManChuSeries } from "./wavetrend";

export interface IndicatorAdapter<T> {
  name: string;
  /** USER_SCRIPT: ported from a Pine script the owner supplied. STANDARD: a published formula. */
  origin: "USER_SCRIPT" | "STANDARD";
  compute(candles: CandleLike[], s: AppSettings): T;
}

export type IndicatorSet = { atr: number[]; ema: number[]; smc: SmcSeries; vmc: VuManChuSeries; asi: AsiSeries; macd: MacdSeries };

export const INDICATORS: { [K in keyof IndicatorSet]: IndicatorAdapter<IndicatorSet[K]> } = {
  atr: { name: "ATR(14)", origin: "STANDARD", compute: (c, s) => atrSeries(highs(c), lows(c), closes(c), s.atrPeriod) },
  ema: { name: "EMA200", origin: "STANDARD", compute: (c, s) => ema(closes(c), s.emaPeriod) },
  smc: { name: "Ultimate SMC", origin: "USER_SCRIPT", compute: (c, s) => smcSeries(c, { ...s.smc, emaLength: s.emaPeriod, tp1Atr: s.tpR[0], tp2Atr: s.tpR[1], tp3Atr: s.tpR[2] }) },
  vmc: { name: "VuManChu Cipher B", origin: "USER_SCRIPT", compute: (c, s) => vuManChuSeries(c, s.vuManChu) },
  asi: { name: "ASI(10)", origin: "STANDARD", compute: (c, s) => asiSeries(c, s.asi) },
  macd: { name: "MACD 12/26/9", origin: "STANDARD", compute: (c, s) => macdSeries(c, { ...s.macd, signalMa: "sma" }) },
};

export function computeAll(candles: CandleLike[], s: AppSettings): IndicatorSet {
  return Object.fromEntries(Object.entries(INDICATORS).map(([k, a]) => [k, a.compute(candles, s)])) as unknown as IndicatorSet;
}
