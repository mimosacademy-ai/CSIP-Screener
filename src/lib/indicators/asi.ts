/**
 * Accumulative Swing Index (ASI) — Wilder (New Concepts in Technical Trading Systems, 1978).
 *
 * EXACT FORMULA USED (the TA-Lib `SI` implementation, which matches Wilder's book):
 *
 *   N = (C  - C1) + 0.5*(C - O) + 0.25*(C1 - O1)
 *   K = max(|H - C1| , |L - C1|)
 *   a = |H - C1| ,  b = |L - C1| ,  d = |H - L| ,  q = 0.25*|C1 - O1|
 *
 *   R = a - 0.5*b + q      if a >= b and a >= d
 *   R = b - 0.5*a + q      else if b >= d
 *   R = d + q              otherwise
 *
 *   SI(bar) = R == 0 ? 0 : 50 * N / R * (K / T)
 *   ASI     = running total of SI
 *
 *   T = "limit move value". Wilder designed it for exchange-limited commodity
 *   markets. Crypto has no limit move, so the constant is arbitrary; we expose it
 *   via `limitMoveMode`:
 *     "percent" -> T = limitMovePercent/100 * close  (default 3%)  -> SI stays in
 *                  roughly +/-50 and is comparable across instruments
 *     "fixed"   -> T = limitMoveValue (raw price units, e.g. 3 as in TA-Lib)
 *     "none"    -> T = 1  (no scaling; only the SHAPE of ASI is meaningful)
 *   In every mode only the sign, slope and shape of ASI are used by the engine —
 *   never an absolute level.
 *
 * WHAT "ASI(10)" MEANS HERE (documented interpretation):
 *   `period = 10` is a SMOOTHING/LOOKBACK setting applied to the accumulative line:
 *     smoothing = "sma"        -> ASI(10) = 10-period SMA of the running ASI total
 *     smoothing = "ema"        -> ASI(10) = 10-period EMA of the running ASI total
 *     smoothing = "rolling_sum"-> ASI(10) = 10-period sum of raw SI (per-bar swing
 *                                 energy over the last 10 bars)
 *   ASI(10) is used for DIRECTION, SLOPE and STRUCTURAL CONFIRMATION. It is NOT
 *   treated as a fixed overbought/oversold oscillator — the ASI has no bounded
 *   scale, and the engine never maps it to a 0-100 overbought/oversold band.
 *   RSI (or any other oscillator) is never substituted for it.
 */
import {
  type CandleLike,
  closes,
  ema,
  highs,
  isNum,
  lows,
  nanArray,
  opens,
  sma,
} from "./core";

export type AsiSettings = {
  period: number;
  smoothing: "sma" | "ema" | "rolling_sum";
  limitMoveMode: "percent" | "fixed" | "none";
  limitMovePercent: number;
  limitMoveValue: number;
};

export type AsiSeries = {
  si: number[];
  asi: number[];
  asiSmooth: number[];
};

export function asiSeries(candles: CandleLike[], s: AsiSettings): AsiSeries {
  const n = candles.length;
  const O = opens(candles);
  const H = highs(candles);
  const L = lows(candles);
  const C = closes(candles);

  const si = nanArray(n);
  const asi = nanArray(n);
  let total = 0;

  for (let i = 1; i < n; i++) {
    const c = C[i];
    const c1 = C[i - 1];
    const o = O[i];
    const o1 = O[i - 1];
    const h = H[i];
    const l = L[i];

    const a = Math.abs(h - c1);
    const b = Math.abs(l - c1);
    const d = Math.abs(h - l);
    const q = 0.25 * Math.abs(c1 - o1);
    const N = c - c1 + 0.5 * (c - o) + 0.25 * (c1 - o1);
    const K = Math.max(a, b);

    let R: number;
    if (a >= b && a >= d) R = a - 0.5 * b + q;
    else if (b >= d) R = b - 0.5 * a + q;
    else R = d + q;

    if (R === 0) {
      si[i] = 0;
    } else {
      const T =
        s.limitMoveMode === "percent"
          ? Math.max((s.limitMovePercent / 100) * c, 1e-12)
          : s.limitMoveMode === "fixed"
            ? s.limitMoveValue
            : 1;
      si[i] = (50 * N * K) / (R * T);
    }
    total += si[i];
    asi[i] = total;
  }

  const src = s.smoothing === "rolling_sum" ? si : asi;
  const asiSmooth =
    s.smoothing === "ema" ? ema(src, s.period) : sma(src, s.period);

  return { si, asi, asiSmooth };
}

export type AsiSnapshot = ReturnType<typeof analyzeAsi>;

/**
 * +1 bullish, -1 bearish, 0 undecided. For "sma"/"ema" this is the ASI line against
 * its own average; "rolling_sum" is already a windowed sum, so its sign is used.
 */
export function asiSide(asi: number[], asiSmooth: number[], i: number, s: AsiSettings): number {
  if (!isNum(asiSmooth[i])) return 0;
  return Math.sign(s.smoothing === "rolling_sum" ? asiSmooth[i] : asi[i] - asiSmooth[i]);
}

/** Direction / slope / structural confirmation derived from ASI(10). */
export function analyzeAsi(candles: CandleLike[], s: AsiSettings) {
  const { si, asi, asiSmooth } = asiSeries(candles, s);
  const i = candles.length - 1;
  const val = asiSmooth[i];
  const prev = asiSmooth[Math.max(0, i - 1)];
  const slopeBars = Math.max(1, Math.min(3, s.period));
  const back = asiSmooth[Math.max(0, i - slopeBars)];
  const slope = isNum(val) && isNum(back) ? val - back : NaN;

  // Structural confirmation: does the ASI(10) line agree with its own 10-bar
  // structure (higher-high / lower-low) and with the last price close?
  const window = Math.min(10, candles.length - 1);
  let asiHigh = -Infinity;
  let asiLow = Infinity;
  for (let k = Math.max(0, i - window); k <= i; k++) {
    if (!isNum(asiSmooth[k])) continue;
    asiHigh = Math.max(asiHigh, asiSmooth[k]);
    asiLow = Math.min(asiLow, asiSmooth[k]);
  }
  const nearHigh = isNum(val) && asiHigh - val < Math.abs(asiHigh - asiLow) * 0.1;
  const nearLow = isNum(val) && val - asiLow < Math.abs(asiHigh - asiLow) * 0.1;

  // The running total starts at whatever bar the history starts at, so its sign
  // carries no meaning. The line against its own average does.
  const above = asiSide(asi, asiSmooth, i, s);
  const bullVotes: string[] = [];
  const bearVotes: string[] = [];
  if (above > 0) bullVotes.push(`ASI above its ${s.period}-bar average`);
  if (above < 0) bearVotes.push(`ASI below its ${s.period}-bar average`);
  if (isNum(slope) && slope > 0) bullVotes.push(`ASI(${s.period}) rising over ${slopeBars} bars`);
  if (isNum(slope) && slope < 0) bearVotes.push(`ASI(${s.period}) falling over ${slopeBars} bars`);
  if (nearHigh) bullVotes.push("ASI at 10-bar high");
  if (nearLow) bearVotes.push("ASI at 10-bar low");

  const bull = bullVotes.length;
  const bear = bearVotes.length;
  const direction = bull === 0 && bear === 0 ? "NEUTRAL" : bull > bear ? "BULLISH" : bear > bull ? "BEARISH" : "NEUTRAL";
  const ratio = (bull - bear) / Math.max(1, bull + bear);

  return {
    direction,
    score: Math.round(Math.max(0, Math.min(100, 50 + ratio * 50))),
    si: si[i],
    asi: asi[i],
    asiSmooth: val,
    side: above,
    slope,
    nearHigh,
    nearLow,
    settings: s,
    bullVotes,
    bearVotes,
  };
}
