/**
 * Standard indicators beside the two ported scripts: EMA 20/50/200, RSI, Bollinger
 * Bands, relative volume, swing structure and the premium/discount range. Pure and
 * bar-by-bar: the value at bar i uses bars 0..i only, so the live scanner and the
 * replay read the same numbers.
 */
import { type CandleLike, atrSeries, closes, ema, highs, isNum, lows, nanArray, rsiSeries, sma } from "./core";

/** The parameters are part of the definition, so they live next to it. */
export const FEATURES = { emaFast: 20, emaMid: 50, emaSlow: 200, rsi: 14, bb: 20, bbDev: 2, volume: 20, slopeBars: 10, flowBars: 10, atrRankBars: 100 } as const;

export type SwingLabel = "HH_HL" | "LH_LL" | "MIXED" | "UNKNOWN";

export type FeatureSeries = {
  ema20: number[];
  ema50: number[];
  ema200: number[];
  rsi: number[];
  bbMid: number[];
  bbUpper: number[];
  bbLower: number[];
  /** Volume against the mean of the 20 bars before it. */
  relVolume: number[];
  /** Share of the last 10 bars' volume that closed up minus the share that closed down, -1 to 1. */
  volumeBalance: number[];
  atr: number[];
  /** Share of the last 100 ATR readings, in percent of price, below the present one. */
  atrRank: number[];
  swing: SwingLabel[];
  /** Position of the close between the last swing low (0) and the last swing high (1). */
  rangePos: number[];
};

type Swings = { lastSwingHigh: number[]; lastSwingLow: number[] };

export type FeaturePeriods = { emaFast: number; emaMid: number; emaSlow: number; rsi: number };
export function featureSeries(candles: CandleLike[], swings: Swings, periods: FeaturePeriods = FEATURES): FeatureSeries {
  const n = candles.length;
  const c = closes(candles);
  const v = candles.map((b) => b.volume ?? 0);
  const F = FEATURES;
  const bbMid = sma(c, F.bb);
  const bbUpper = nanArray(n);
  const bbLower = nanArray(n);
  const relVolume = nanArray(n);
  const volumeBalance = nanArray(n);
  const atrRank = nanArray(n);
  const rangePos = nanArray(n);
  const swing: SwingLabel[] = new Array(n).fill("UNKNOWN");
  const atr = atrSeries(highs(candles), lows(candles), c, 14);
  const atrPct = atr.map((a, i) => (isNum(a) && c[i] > 0 ? a / c[i] : NaN));

  let prevHigh = NaN, prevLow = NaN, high = NaN, low = NaN;
  for (let i = 0; i < n; i++) {
    if (i + 1 >= F.bb) {
      let sq = 0;
      for (let k = i - F.bb + 1; k <= i; k++) sq += (c[k] - bbMid[i]) ** 2;
      const dev = F.bbDev * Math.sqrt(sq / F.bb);
      bbUpper[i] = bbMid[i] + dev;
      bbLower[i] = bbMid[i] - dev;
    }
    if (i >= F.volume) {
      let sum = 0;
      for (let k = i - F.volume; k < i; k++) sum += v[k];
      relVolume[i] = sum > 0 ? v[i] / (sum / F.volume) : NaN;
    }
    if (i + 1 >= F.flowBars) {
      let up = 0, down = 0;
      for (let k = i - F.flowBars + 1; k <= i; k++) {
        if (c[k] > candles[k].open) up += v[k];
        else if (c[k] < candles[k].open) down += v[k];
      }
      volumeBalance[i] = up + down > 0 ? (up - down) / (up + down) : NaN;
    }
    if (i >= F.atrRankBars && isNum(atrPct[i])) {
      let below = 0, seen = 0;
      for (let k = i - F.atrRankBars; k < i; k++) if (isNum(atrPct[k])) { seen++; if (atrPct[k] < atrPct[i]) below++; }
      atrRank[i] = seen ? below / seen : NaN;
    }
    // A new confirmed swing replaces the last one, which becomes the one to compare with.
    if (isNum(swings.lastSwingHigh[i]) && swings.lastSwingHigh[i] !== high) { prevHigh = high; high = swings.lastSwingHigh[i]; }
    if (isNum(swings.lastSwingLow[i]) && swings.lastSwingLow[i] !== low) { prevLow = low; low = swings.lastSwingLow[i]; }
    if (isNum(prevHigh) && isNum(prevLow)) swing[i] = high > prevHigh && low > prevLow ? "HH_HL" : high < prevHigh && low < prevLow ? "LH_LL" : "MIXED";
    if (isNum(high) && isNum(low) && high > low) rangePos[i] = (c[i] - low) / (high - low);
  }
  return {
    ema20: ema(c, periods.emaFast), ema50: ema(c, periods.emaMid), ema200: ema(c, periods.emaSlow), rsi: rsiSeries(c, periods.rsi),
    bbMid, bbUpper, bbLower, relVolume, volumeBalance, atr, atrRank, swing, rangePos,
  };
}

/** One bar of every feature. Null means the reading does not exist yet, never zero. */
export type FeatureReading = {
  ema20: number | null;
  ema50: number | null;
  ema200: number | null;
  /** +1 when 20 > 50 > 200, -1 when 20 < 50 < 200, otherwise 0. */
  emaStack: number;
  /** Change of EMA50 over 10 bars, in ATR. */
  slopeAtr: number | null;
  rsi: number | null;
  /** Close inside the Bollinger Bands: 0 at the lower band, 1 at the upper. */
  bbPos: number | null;
  bbWidthPct: number | null;
  relVolume: number | null;
  volumeBalance: number | null;
  atrRank: number | null;
  swing: SwingLabel;
  rangePos: number | null;
  /** Distance of the close from EMA20 in ATR, signed. */
  stretchAtr: number | null;
};

const val = (x: number | undefined) => (isNum(x) ? x : null);

export function readFeatures(s: FeatureSeries, candles: CandleLike[], i: number): FeatureReading {
  const [e20, e50, e200, atr] = [s.ema20[i], s.ema50[i], s.ema200[i], s.atr[i]];
  const back = s.ema50[i - FEATURES.slopeBars];
  const width = s.bbUpper[i] - s.bbLower[i];
  const close = candles[i].close;
  return {
    ema20: val(e20), ema50: val(e50), ema200: val(e200),
    emaStack: e20 > e50 && e50 > e200 ? 1 : e20 < e50 && e50 < e200 ? -1 : 0,
    slopeAtr: isNum(back) && isNum(e50) && atr > 0 ? (e50 - back) / atr : null,
    rsi: val(s.rsi[i]),
    bbPos: width > 0 ? (close - s.bbLower[i]) / width : null,
    bbWidthPct: width > 0 ? (width / s.bbMid[i]) * 100 : null,
    relVolume: val(s.relVolume[i]),
    volumeBalance: val(s.volumeBalance[i]),
    atrRank: val(s.atrRank[i]),
    swing: s.swing[i],
    rangePos: val(s.rangePos[i]),
    stretchAtr: isNum(e20) && atr > 0 ? (close - e20) / atr : null,
  };
}
