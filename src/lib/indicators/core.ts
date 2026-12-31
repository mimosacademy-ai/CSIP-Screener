/**
 * Core numeric primitives shared by the indicator modules.
 * All arrays are aligned to the input candle series; warm-up values are NaN,
 * mirroring Pine's `na` semantics (so no future data is ever required).
 */

export function nanArray(n: number): number[] {
  return new Array<number>(n).fill(NaN);
}

export function isNum(v: number | undefined | null): v is number {
  return typeof v === "number" && Number.isFinite(v);
}

export function last<T>(arr: T[]): T | undefined {
  return arr.length ? arr[arr.length - 1] : undefined;
}

export function lastNum(arr: number[]): number {
  const v = last(arr);
  return isNum(v) ? v : NaN;
}

/**
 * Simple moving average. Warm-up bars (na in Pine) are skipped, so the average is
 * only emitted once `len` VALID observations exist inside the window. This mirrors
 * Pine, where `sma(na...)` yields na until enough real bars exist, and prevents
 * NaN from poisoning the rolling state on every downstream indicator.
 */
export function sma(src: number[], len: number): number[] {
  const out = nanArray(src.length);
  if (len <= 0) return out;
  const window: number[] = [];
  for (let i = 0; i < src.length; i++) {
    const v = src[i];
    if (Number.isFinite(v)) {
      window.push(v);
      if (window.length > len) window.shift();
    }
    if (window.length === len) out[i] = window.reduce((a, b) => a + b, 0) / len;
  }
  return out;
}

/** Exponential moving average seeded with an SMA of the first `len` valid bars. */
export function ema(src: number[], len: number): number[] {
  const out = nanArray(src.length);
  if (len <= 0) return out;
  const alpha = 2 / (len + 1);
  let seedSum = 0;
  let count = 0;
  let seeded = false;
  let prev = NaN;
  for (let i = 0; i < src.length; i++) {
    const v = src[i];
    if (!Number.isFinite(v)) continue;
    if (!seeded) {
      seedSum += v;
      count++;
      if (count === len) {
        prev = seedSum / len;
        out[i] = prev;
        seeded = true;
      }
    } else {
      prev = alpha * v + (1 - alpha) * prev;
      out[i] = prev;
    }
  }
  return out;
}

/** Wilder's RMA (RMA = RMA[src,1/len]), seeded with an SMA of the first valid bars. */
export function rma(src: number[], len: number): number[] {
  const out = nanArray(src.length);
  if (len <= 0) return out;
  const alpha = 1 / len;
  let seedSum = 0;
  let count = 0;
  let seeded = false;
  let prev = NaN;
  for (let i = 0; i < src.length; i++) {
    const v = src[i];
    if (!Number.isFinite(v)) continue;
    if (!seeded) {
      seedSum += v;
      count++;
      if (count === len) {
        prev = seedSum / len;
        out[i] = prev;
        seeded = true;
      }
    } else {
      prev = alpha * v + (1 - alpha) * prev;
      out[i] = prev;
    }
  }
  return out;
}

export function highest(src: number[], len: number): number[] {
  const out = nanArray(src.length);
  for (let i = 0; i < src.length; i++) {
    if (i < len - 1) continue;
    let m = -Infinity;
    for (let k = i - len + 1; k <= i; k++) m = Math.max(m, src[k]);
    out[i] = m;
  }
  return out;
}

export function lowest(src: number[], len: number): number[] {
  const out = nanArray(src.length);
  for (let i = 0; i < src.length; i++) {
    if (i < len - 1) continue;
    let m = Infinity;
    for (let k = i - len + 1; k <= i; k++) m = Math.min(m, src[k]);
    out[i] = m;
  }
  return out;
}

/** Pine `change(x) = x - x[1]`. */
export function change(src: number[]): number[] {
  const out = nanArray(src.length);
  for (let i = 1; i < src.length; i++) out[i] = src[i] - src[i - 1];
  return out;
}

/** Pine `cross(a,b)`: true on the bar where the series relative position flips. */
export function cross(a: number[], b: number[]): boolean[] {
  const out = new Array<boolean>(a.length).fill(false);
  for (let i = 1; i < a.length; i++) {
    const d0 = a[i] - b[i];
    const d1 = a[i - 1] - b[i - 1];
    if (!Number.isFinite(d0) || !Number.isFinite(d1)) continue;
    out[i] = (d1 < 0 && d0 > 0) || (d1 > 0 && d0 < 0);
  }
  return out;
}

export function crossover(a: number[], b: number[]): boolean[] {
  const out = new Array<boolean>(a.length).fill(false);
  for (let i = 1; i < a.length; i++) {
    const d1 = a[i - 1] - b[i - 1];
    const d0 = a[i] - b[i];
    if (!Number.isFinite(d0) || !Number.isFinite(d1)) continue;
    out[i] = d1 <= 0 && d0 > 0;
  }
  return out;
}

export function crossunder(a: number[], b: number[]): boolean[] {
  return crossover(b, a);
}

/** Pine `valuewhen(cond, src, occurrence)` evaluated with a trailing offset. */
export function valuewhenValues(
  cond: boolean[],
  src: number[],
  offset: number,
): number[] {
  // returns for each bar the value of `src[?]` at the most recent occurrence of cond
  const out = nanArray(src.length);
  let lastVal = NaN;
  for (let i = 0; i < src.length; i++) {
    const idx = i - offset;
    if (idx >= 0 && cond[idx] && Number.isFinite(src[idx])) lastVal = src[idx];
    out[i] = lastVal;
  }
  return out;
}

/** Pine `ta.barssince(cond)` (na until first occurrence). */
export function barssince(cond: boolean[]): number[] {
  const out = nanArray(cond.length);
  let lastIdx = -1;
  for (let i = 0; i < cond.length; i++) {
    if (cond[i]) lastIdx = i;
    out[i] = lastIdx >= 0 ? i - lastIdx : NaN;
  }
  return out;
}

/** Wilder ATR (ta.atr = RMA(tr, len)). */
export function atrSeries(
  highs: number[],
  lows: number[],
  closes: number[],
  len: number,
): number[] {
  const tr = nanArray(closes.length);
  for (let i = 0; i < closes.length; i++) {
    if (i === 0) {
      tr[i] = highs[i] - lows[i];
      continue;
    }
    tr[i] = Math.max(
      highs[i] - lows[i],
      Math.abs(highs[i] - closes[i - 1]),
      Math.abs(lows[i] - closes[i - 1]),
    );
  }
  return rma(tr, len);
}

/** RSI (Wilder smoothing), Pine ta.rsi. Bar 0 has no prior close (na), so the
 *  gain/loss series starts at index 1 exactly as in Pine. */
export function rsiSeries(src: number[], len: number): number[] {
  const gains = nanArray(src.length);
  const losses = nanArray(src.length);
  for (let i = 1; i < src.length; i++) {
    const d = src[i] - src[i - 1];
    if (!Number.isFinite(d)) continue;
    gains[i] = Math.max(d, 0);
    losses[i] = Math.max(-d, 0);
  }
  const ag = rma(gains, len);
  const al = rma(losses, len);
  const out = nanArray(src.length);
  for (let i = 0; i < src.length; i++) {
    if (!isNum(ag[i]) || !isNum(al[i])) continue;
    out[i] = al[i] === 0 ? 100 : 100 - 100 / (1 + ag[i] / al[i]);
  }
  return out;
}

/** Pine ta.stoch: 100*(src - lowest(low,len)) / (highest(high,len) - lowest(low,len)). */
export function stochSeries(
  src: number[],
  highs: number[],
  lows: number[],
  len: number,
): number[] {
  const hh = highest(highs, len);
  const ll = lowest(lows, len);
  const out = nanArray(src.length);
  for (let i = 0; i < src.length; i++) {
    const range = hh[i] - ll[i];
    if (!isNum(range) || range === 0) continue;
    out[i] = ((src[i] - ll[i]) / range) * 100;
  }
  return out;
}

export type CandleLike = {
  openTimeMs: number;
  closeTimeMs: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
  turnover: number;
  /** Explicit provider marker; replay refuses these instead of using a forming bar. */
  inProgress?: boolean;
};

export function closes(c: CandleLike[]): number[] {
  return c.map((x) => x.close);
}
export function opens(c: CandleLike[]): number[] {
  return c.map((x) => x.open);
}
export function highs(c: CandleLike[]): number[] {
  return c.map((x) => x.high);
}
export function lows(c: CandleLike[]): number[] {
  return c.map((x) => x.low);
}
export function hlc3(c: CandleLike[]): number[] {
  return c.map((x) => (x.high + x.low + x.close) / 3);
}
