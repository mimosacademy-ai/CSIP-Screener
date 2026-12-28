/**
 * MACD (default 12 / 26 / 9) — momentum confirmation component only.
 * Uses SMA for the signal line (matching the supplied VuManChu `f_macd`, which
 * uses `sma(macd, sigsmooth)` rather than ta.ema). Pine's ta.macd uses EMA for
 * the signal line; the difference is exposed via `signalMa: "sma" | "ema"`.
 */
import { type CandleLike, closes, crossover, crossunder, ema, isNum, sma } from "./core";

export type MacdSettings = {
  fast: number;
  slow: number;
  signal: number;
  signalMa: "sma" | "ema";
};

export type MacdSeries = {
  macd: number[];
  signal: number[];
  hist: number[];
  crossUp: boolean[];
  crossDown: boolean[];
};

export function macdSeries(candles: CandleLike[], s: MacdSettings): MacdSeries {
  const c = closes(candles);
  const fastMa = ema(c, s.fast);
  const slowMa = ema(c, s.slow);
  const macd = c.map((_, i) =>
    isNum(fastMa[i]) && isNum(slowMa[i]) ? fastMa[i] - slowMa[i] : NaN,
  );
  const signal = s.signalMa === "ema" ? ema(macd, s.signal) : sma(macd, s.signal);
  const hist = macd.map((v, i) => (isNum(v) && isNum(signal[i]) ? v - signal[i] : NaN));
  return {
    macd,
    signal,
    hist,
    crossUp: crossover(macd, signal),
    crossDown: crossunder(macd, signal),
  };
}

export function analyzeMacd(candles: CandleLike[], s: MacdSettings) {
  const full = macdSeries(candles, s);
  const i = candles.length - 1;
  const macdVal = full.macd[i];
  const signalVal = full.signal[i];
  const hist = full.hist[i];
  const histPrev = full.hist[Math.max(0, i - 1)];
  const histPrev2 = full.hist[Math.max(0, i - 2)];

  const bullVotes: string[] = [];
  const bearVotes: string[] = [];
  if (isNum(macdVal) && isNum(signalVal)) {
    if (macdVal > signalVal) bullVotes.push(`MACD ${macdVal.toFixed(4)} above signal ${signalVal.toFixed(4)}`);
    if (macdVal < signalVal) bearVotes.push(`MACD below signal`);
    if (full.crossUp[i]) bullVotes.push("MACD bullish crossover");
    if (full.crossDown[i]) bearVotes.push("MACD bearish crossover");
    if (macdVal > 0) bullVotes.push("MACD above zero line");
    if (macdVal < 0) bearVotes.push("MACD below zero line");
    if (isNum(hist) && isNum(histPrev)) {
      if (hist > histPrev) bullVotes.push("Histogram expanding");
      if (hist < histPrev) bearVotes.push("Histogram contracting");
      if (isNum(histPrev2) && hist > histPrev && histPrev > histPrev2)
        bullVotes.push("Histogram accelerating");
      if (isNum(histPrev2) && hist < histPrev && histPrev < histPrev2)
        bearVotes.push("Histogram decelerating");
    }
  }

  const bull = bullVotes.length;
  const bear = bearVotes.length;
  const direction = bull === 0 && bear === 0 ? "NEUTRAL" : bull > bear ? "BULLISH" : bear > bull ? "BEARISH" : "NEUTRAL";
  const ratio = (bull - bear) / Math.max(1, bull + bear);

  return {
    direction,
    score: Math.round(Math.max(0, Math.min(100, 50 + ratio * 50))),
    macd: macdVal,
    signal: signalVal,
    histogram: hist,
    histogramPrev: histPrev,
    crossUp: full.crossUp[i],
    crossDown: full.crossDown[i],
    bullVotes,
    bearVotes,
  };
}

export type MacdSnapshot = ReturnType<typeof analyzeMacd>;
