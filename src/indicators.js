// Semua fungsi adalah kausal: nilai pada indeks i hanya bergantung pada data 0..i.
// null bermaksud "tiada data" (warm-up atau tidak boleh dikira).

/** Purata bergerak: seed SMA `period` nilai pertama, kemudian pelicinan `alpha`. null menyebabkan seed semula. */
function smooth(values, period, alpha) {
  const out = new Array(values.length).fill(null);
  let start = 0;
  let prev = null;
  for (let i = 0; i < values.length; i++) {
    if (values[i] === null) {
      start = i + 1;
      prev = null;
    } else if (prev !== null) {
      prev += alpha * (values[i] - prev);
      out[i] = prev;
    } else if (i - start + 1 === period) {
      // dikira sebagai beza daripada nilai pertama supaya siri rata kekal tepat
      let diff = 0;
      for (let k = start; k <= i; k++) diff += values[k] - values[start];
      prev = values[start] + diff / period;
      out[i] = prev;
    }
  }
  return out;
}

export const ema = (values, period) => smooth(values, period, 2 / (period + 1));

/** Pelicinan Wilder (RMA). */
export const rma = (values, period) => smooth(values, period, 1 / period);

export function atr(candles, period) {
  const tr = candles.map((c, i) => {
    if (i === 0) return c.high - c.low;
    const pc = candles[i - 1].close;
    return Math.max(c.high - c.low, Math.abs(c.high - pc), Math.abs(c.low - pc));
  });
  return rma(tr, period);
}

const sub = (a, b) => a.map((v, i) => (v === null || b[i] === null ? null : v - b[i]));

export function macd(values, fast, slow, signalPeriod) {
  const line = sub(ema(values, fast), ema(values, slow));
  const signal = ema(line, signalPeriod);
  return { line, signal, hist: sub(line, signal) };
}

/**
 * WaveTrend (formula LazyBear): ap = hlc3; esa = EMA(ap, channel); d = EMA(|ap - esa|, channel);
 * ci = (ap - esa) / (0.015 * d); wt1 = EMA(ci, average); wt2 = SMA(wt1, signal).
 */
export function wavetrend(candles, channel, average, signalPeriod) {
  const ap = candles.map((c) => (c.high + c.low + c.close) / 3);
  const esa = ema(ap, channel);
  const dev = sub(ap, esa);
  const d = ema(dev.map((v) => (v === null ? null : Math.abs(v))), channel);
  const ci = dev.map((v, i) => (v === null || !d[i] ? null : v / (0.015 * d[i])));
  const wt1 = ema(ci, average);
  const wt2 = wt1.map((_, i) => {
    if (i < signalPeriod - 1) return null;
    const window = wt1.slice(i - signalPeriod + 1, i + 1);
    return window.includes(null) ? null : window.reduce((a, b) => a + b, 0) / signalPeriod;
  });
  return { wt1, wt2 };
}

/** Accumulative Swing Index (Wilder). `si` ialah Swing Index setiap bar, `line` jumlah terkumpulnya. */
export function asi(candles, limitMove) {
  const si = candles.map((c, i) => {
    if (i === 0) return null;
    const p = candles[i - 1];
    const a = Math.abs(c.high - p.close);
    const b = Math.abs(c.low - p.close);
    const range = c.high - c.low;
    const d = Math.abs(p.close - p.open);
    let r = range;
    if (a >= b && a >= range) r = a - 0.5 * b;
    else if (b >= a && b >= range) r = b - 0.5 * a;
    r += 0.25 * d;
    if (r === 0) return 0;
    const move = c.close - p.close + 0.5 * (c.close - c.open) + 0.25 * (p.close - p.open);
    return ((50 * move) / r) * (Math.max(a, b) / limitMove);
  });
  let total = 0;
  const line = si.map((v) => (v === null ? null : (total += v)));
  return { si, line };
}

/**
 * Bacaan ASI pada bar t. `change` = ASI[t] - ASI[t - lookback], dikira daripada jumlah SI dalam
 * tetingkap itu sahaja supaya tidak bergantung pada candle pertama.
 */
export function asiAt({ si, line }, t, lookback) {
  const value = line[t] ?? null;
  let change = null;
  if (t >= lookback && value !== null) change = si.slice(t - lookback + 1, t + 1).reduce((a, v) => a + v, 0);
  const direction = change > 0 ? 'UP' : change < 0 ? 'DOWN' : null;
  return { value, change, direction };
}
