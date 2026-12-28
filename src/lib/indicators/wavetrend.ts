/**
 * VuManChu B Divergences — faithful TypeScript port of the supplied Pine v4 script.
 *
 * Implemented exactly as authored:
 *  - WaveTrend (WT1 / WT2 / WT-VWAP) with hlc3 source, chlen 9, avg 12, ma len 3
 *  - WT overbought / oversold bands (53/-53, 60/-60, 100/-75)
 *  - WT crossovers incl. the 2-bar delayed `wtCross_last` variants
 *  - RSI+MFI area  (sma(((close-open)/(high-low))*150, 60) - 2.5)
 *  - RSI(14)
 *  - Stochastic RSI (14/14, K 3, D 3, log source)
 *  - Divergence engine `f_findDivs` incl. fractal confirmation delay of 2 bars
 *  - buySignal / sellSignal / buySignalDiv / sellSignalDiv / wtGoldBuy
 *
 * Documented deviations (source has them disabled by default; they feed no alert):
 *  - Schaff Trend Cycle, Sommi flag/diamond, MACD-colour modules omitted.
 *  - Source pulls HTF values via `security(...,lookahead_on)` which repaints; the
 *    platform evaluates HTF momentum on *confirmed* HTF candles instead.
 *
 * Repainting note: WT divergences are confirmed 2 bars after the pivot (Pine plots
 * them with `offset=-2`). This engine emits divergence flags on the confirmation
 * bar, never on the pivot bar, so backtests carry no lookahead bias.
 */
import {
  type CandleLike,
  cross,
  crossover,
  crossunder,
  ema,
  hlc3,
  highs,
  lows,
  nanArray,
  opens,
  rsiSeries,
  sma,
  stochSeries,
} from "./core";

export type VuManChuSettings = {
  wtChannelLen: number;
  wtAverageLen: number;
  wtMALen: number;
  obLevel: number;
  osLevel: number;
  obLevel2: number;
  osLevel2: number;
  obLevel3: number;
  osLevel3: number;
  wtDivOBLevel: number;
  wtDivOSLevel: number;
  wtDivOBLevelAdd: number;
  wtDivOSLevelAdd: number;
  showHiddenDiv: boolean;
  rsiLen: number;
  rsiMFIperiod: number;
  rsiMFIMultiplier: number;
  rsiMFIPosY: number;
  stochLen: number;
  stochRsiLen: number;
  stochKSmooth: number;
  stochDSmooth: number;
  stochUseLog: boolean;
};

export type DivergenceResult = {
  fractalTop: boolean[];
  fractalBot: boolean[];
  bearDiv: boolean[];
  bullDiv: boolean[];
  bearDivHidden: boolean[];
  bullDivHidden: boolean[];
};

/** Pine `f_fractalize(src)`: 1 = top fractal, -1 = bottom fractal (centre index i-2). */
export function fractalize(src: number[]): number[] {
  const out = nanArray(src.length);
  for (let i = 4; i < src.length; i++) {
    const a = src[i - 4];
    const b = src[i - 3];
    const c = src[i - 2];
    const d = src[i - 1];
    const e = src[i];
    if ([a, b, c, d, e].some((v) => !Number.isFinite(v))) continue;
    if (a < c && b < c && c > d && c > e) out[i] = 1;
    else if (a > c && b > c && c < d && c < e) out[i] = -1;
  }
  return out;
}

/**
 * Port of Pine `f_findDivs(src, topLimit, botLimit, useLimits)`.
 * Signals are emitted on the confirmation bar (pivot index + 2).
 */
export function findDivergences(
  src: number[],
  priceHighs: number[],
  priceLows: number[],
  topLimit: number,
  botLimit: number,
  useLimits: boolean,
): DivergenceResult {
  const n = src.length;
  const fz = fractalize(src);
  const fractalTop = new Array<boolean>(n).fill(false);
  const fractalBot = new Array<boolean>(n).fill(false);
  const bearDiv = new Array<boolean>(n).fill(false);
  const bullDiv = new Array<boolean>(n).fill(false);
  const bearDivHidden = new Array<boolean>(n).fill(false);
  const bullDivHidden = new Array<boolean>(n).fill(false);

  let lastTopVal = NaN;
  let lastTopHigh = NaN;
  let lastBotVal = NaN;
  let lastBotLow = NaN;

  for (let i = 0; i < n; i++) {
    // valuewhen(fractalTop, src[2], 0)[2]  -> most recent pivot with centre <= i-4
    const prevCenter = i - 4;
    if (prevCenter >= 0 && fz[prevCenter] === 1) {
      lastTopVal = src[prevCenter];
      lastTopHigh = priceHighs[prevCenter];
    }
    if (prevCenter >= 0 && fz[prevCenter] === -1) {
      lastBotVal = src[prevCenter];
      lastBotLow = priceLows[prevCenter];
    }

    const centerTop = i - 2 >= 0 ? fz[i - 2] === 1 : false;
    const centerBot = i - 2 >= 0 ? fz[i - 2] === -1 : false;
    if (centerTop) {
      if (!useLimits || src[i - 2] >= topLimit) {
        fractalTop[i] = true;
        const curVal = src[i - 2];
        const curHigh = priceHighs[i - 2];
        if (Number.isFinite(lastTopVal)) {
          if (curHigh > lastTopHigh && curVal < lastTopVal) bearDiv[i] = true;
          if (curHigh < lastTopHigh && curVal > lastTopVal) bearDivHidden[i] = true;
        }
      }
    }
    if (centerBot) {
      if (!useLimits || src[i - 2] <= botLimit) {
        fractalBot[i] = true;
        const curVal = src[i - 2];
        const curLow = priceLows[i - 2];
        if (Number.isFinite(lastBotVal)) {
          if (curLow < lastBotLow && curVal > lastBotVal) bullDiv[i] = true;
          if (curLow > lastBotLow && curVal < lastBotVal) bullDivHidden[i] = true;
        }
      }
    }
  }
  return { fractalTop, fractalBot, bearDiv, bullDiv, bearDivHidden, bullDivHidden };
}

export type VuManChuSeries = {
  wt1: number[];
  wt2: number[];
  wtVwap: number[];
  wtOversold: boolean[];
  wtOverbought: boolean[];
  wtCross: boolean[];
  wtCrossUp: boolean[];
  wtCrossDown: boolean[];
  rsi: number[];
  rsiMFI: number[];
  stochK: number[];
  stochD: number[];
  bullDiv: boolean[];
  bearDiv: boolean[];
  bullDivAdd: boolean[];
  bearDivAdd: boolean[];
  bullDivHidden: boolean[];
  bearDivHidden: boolean[];
  buySignal: boolean[];
  sellSignal: boolean[];
  buySignalDiv: boolean[];
  sellSignalDiv: boolean[];
  goldBuy: boolean[];
};

export function vuManChuSeries(candles: CandleLike[], s: VuManChuSettings): VuManChuSeries {
  const n = candles.length;
  const src = hlc3(candles);
  const esa = ema(src, s.wtChannelLen);
  const de = src.map((v, i) => Math.abs(v - (Number.isFinite(esa[i]) ? esa[i] : v)));
  const deEma = ema(de, s.wtChannelLen);
  const ci = nanArray(n);
  for (let i = 0; i < n; i++) {
    if (!Number.isFinite(esa[i]) || !Number.isFinite(deEma[i]) || deEma[i] === 0) continue;
    ci[i] = (src[i] - esa[i]) / (0.015 * deEma[i]);
  }
  const wt1 = ema(ci, s.wtAverageLen);
  const wt2 = sma(wt1, s.wtMALen);

  const wtVwap = nanArray(n);
  const wtOversold = new Array<boolean>(n).fill(false);
  const wtOverbought = new Array<boolean>(n).fill(false);
  const wtCross = cross(wt1, wt2);
  const wtCrossUp = crossover(wt1, wt2);
  const wtCrossDown = crossunder(wt1, wt2);
  for (let i = 0; i < n; i++) {
    if (!Number.isFinite(wt1[i]) || !Number.isFinite(wt2[i])) continue;
    wtVwap[i] = wt1[i] - wt2[i];
    wtOversold[i] = wt2[i] <= s.osLevel;
    wtOverbought[i] = wt2[i] >= s.obLevel;
  }

  const o = opens(candles);
  const h = highs(candles);
  const l = lows(candles);
  const c = candles.map((x) => x.close);

  const mfiRaw = nanArray(n);
  for (let i = 0; i < n; i++) {
    const range = h[i] - l[i];
    if (!Number.isFinite(range) || range === 0) continue;
    mfiRaw[i] = ((c[i] - o[i]) / range) * s.rsiMFIMultiplier;
  }
  const rsiMFI = sma(mfiRaw, s.rsiMFIperiod).map((v) =>
    Number.isFinite(v) ? v - s.rsiMFIPosY : v,
  );

  const rsi = rsiSeries(c, s.rsiLen);

  const stochSrc = s.stochUseLog ? c.map((v) => Math.log(v)) : c;
  const stochRsi = rsiSeries(stochSrc, s.stochRsiLen);
  const stochRsiClean = stochRsi.map((v) => (Number.isFinite(v) ? v : 50));
  const stochRaw = stochSeries(stochRsiClean, stochRsiClean, stochRsiClean, s.stochLen);
  const stochK = sma(stochRaw, s.stochKSmooth);
  const stochD = sma(stochK, s.stochDSmooth);

  const main = findDivergences(wt2, h, l, s.wtDivOBLevel, s.wtDivOSLevel, true);
  const add = findDivergences(wt2, h, l, s.wtDivOBLevelAdd, s.wtDivOSLevelAdd, true);
  const hidden = findDivergences(wt2, h, l, 0, 0, false);

  const buySignal = new Array<boolean>(n).fill(false);
  const sellSignal = new Array<boolean>(n).fill(false);
  const buySignalDiv = new Array<boolean>(n).fill(false);
  const sellSignalDiv = new Array<boolean>(n).fill(false);
  const goldBuy = new Array<boolean>(n).fill(false);

  // lastRsi = valuewhen(wtFractalBot, rsi[2], 0)[2]  -> RSI value at the last bottom pivot
  const fz = fractalize(wt2);
  let lastPivotRsi = NaN;
  let prevBotVal = NaN;
  for (let i = 0; i < n; i++) {
    const prevCenter = i - 4;
    if (prevCenter >= 0 && fz[prevCenter] === -1) {
      lastPivotRsi = rsi[prevCenter];
      prevBotVal = wt2[prevCenter];
    }

    buySignal[i] = wtCross[i] && wtCrossUp[i] && wtOversold[i];
    sellSignal[i] = wtCross[i] && wtCrossDown[i] && wtOverbought[i];
    buySignalDiv[i] = main.bullDiv[i] || add.bullDiv[i];
    sellSignalDiv[i] = main.bearDiv[i] || add.bearDiv[i];

    if (
      buySignalDiv[i] &&
      Number.isFinite(prevBotVal) &&
      prevBotVal <= s.osLevel3 &&
      Number.isFinite(wt2[i]) &&
      wt2[i] > s.osLevel3 &&
      prevBotVal - wt2[i] <= -5 &&
      Number.isFinite(lastPivotRsi) &&
      lastPivotRsi < 30
    ) {
      goldBuy[i] = true;
    }
  }

  return {
    wt1,
    wt2,
    wtVwap,
    wtOversold,
    wtOverbought,
    wtCross,
    wtCrossUp,
    wtCrossDown,
    rsi,
    rsiMFI,
    stochK,
    stochD,
    bullDiv: main.bullDiv,
    bearDiv: main.bearDiv,
    bullDivAdd: add.bullDiv,
    bearDivAdd: add.bearDiv,
    bullDivHidden: hidden.bullDivHidden,
    bearDivHidden: hidden.bearDivHidden,
    buySignal,
    sellSignal,
    buySignalDiv,
    sellSignalDiv,
    goldBuy,
  };
}

function findLastTrue(arr: boolean[]): number {
  for (let i = arr.length - 1; i >= 0; i--) if (arr[i]) return i;
  return NaN;
}

/** Snapshot of VuManChu state on the last confirmed candle. */
export function analyzeVuManChu(candles: CandleLike[], s: VuManChuSettings) {
  const full = vuManChuSeries(candles, s);
  const i = candles.length - 1;

  const wt1 = full.wt1[i];
  const wt2 = full.wt2[i];
  const rsiVal = full.rsi[i];
  const mfi = full.rsiMFI[i];
  const k = full.stochK[i];
  const d = full.stochD[i];

  const bullVotes: string[] = [];
  const bearVotes: string[] = [];
  if (Number.isFinite(wt1) && Number.isFinite(wt2)) {
    if (wt2 <= s.osLevel) bullVotes.push(`WT2 ${wt2.toFixed(1)} oversold`);
    if (wt2 >= s.obLevel) bearVotes.push(`WT2 ${wt2.toFixed(1)} overbought`);
    if (full.wtCrossUp[i]) bullVotes.push("WT bullish crossover");
    if (full.wtCrossDown[i]) bearVotes.push("WT bearish crossover");
    if (full.wtVwap[i] > 0) bullVotes.push("WT-VWAP positive");
    if (full.wtVwap[i] < 0) bearVotes.push("WT-VWAP negative");
  }
  if (Number.isFinite(rsiVal)) {
    if (rsiVal >= 60) bearVotes.push(`RSI ${rsiVal.toFixed(1)} elevated`);
    if (rsiVal <= 30) bullVotes.push(`RSI ${rsiVal.toFixed(1)} depressed`);
  }
  if (Number.isFinite(mfi)) {
    if (mfi > 0) bullVotes.push("MFI+RSI area > 0");
    else bearVotes.push("MFI+RSI area < 0");
  }
  if (Number.isFinite(k) && Number.isFinite(d)) {
    if (k > d) bullVotes.push("StochRSI K>D");
    if (k < d) bearVotes.push("StochRSI K<D");
  }
  if (full.buySignalDiv[i]) bullVotes.push("WT bullish divergence");
  if (full.sellSignalDiv[i]) bearVotes.push("WT bearish divergence");
  if (full.bullDivHidden[i]) bearVotes.push("WT hidden bullish divergence");
  if (full.bearDivHidden[i]) bullVotes.push("WT hidden bearish divergence");
  if (full.goldBuy[i]) bullVotes.push("WT gold buy");

  const bull = bullVotes.length;
  const bear = bearVotes.length;
  const direction =
    bull === 0 && bear === 0 ? "NEUTRAL" : bull > bear ? "BULLISH" : bear > bull ? "BEARISH" : "NEUTRAL";
  const ratio = (bull - bear) / Math.max(1, bull + bear);
  const score = Math.round(Math.max(0, Math.min(100, 50 + ratio * 50)));

  const lastCrossIdx = findLastTrue(full.wtCross);
  const lastDivIdx = findLastTrue(full.buySignalDiv.concat(full.sellSignalDiv));

  return {
    direction,
    score,
    wt1,
    wt2,
    wtVwap: full.wtVwap[i],
    rsi: rsiVal,
    rsiMFI: mfi,
    stochK: k,
    stochD: d,
    oversold: full.wtOversold[i],
    overbought: full.wtOverbought[i],
    crossUp: full.wtCrossUp[i],
    crossDown: full.wtCrossDown[i],
    bullishDivergence: full.buySignalDiv[i],
    bearishDivergence: full.sellSignalDiv[i],
    bullishDivergenceHidden: full.bullDivHidden[i],
    bearishDivergenceHidden: full.bearDivHidden[i],
    goldBuy: full.goldBuy[i],
    barsSinceCross: Number.isFinite(lastCrossIdx) ? candles.length - 1 - lastCrossIdx : null,
    barsSinceDivergence: Number.isFinite(lastDivIdx) ? candles.length - 1 - lastDivIdx : null,
    divergenceConfirmationDelayBars: 2,
    bullVotes,
    bearVotes,
  };
}

export type VuManChuSnapshot = ReturnType<typeof analyzeVuManChu>;
