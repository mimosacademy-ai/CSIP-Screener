import { CONFIG, INTERVALS } from './config.js';
import { ema, atr, macd, wavetrend, asi, asiAt } from './indicators.js';
import { swings, lastSwing, structureEvent, orderBlock, fairValueGap } from './structure.js';

export function emptyResult(reason) {
  return {
    status: 'NO_DATA',
    direction: null,
    reason,
    price: null,
    candleCloseTime: null,
    bias: { h4: null, h1: null, m15: null },
    triggers: { macd: false, wavetrend: false, structure: false },
    indicators: { ema200: null, atr14: null, macdHist: null, wt1: null, wt2: null },
    asi: { value: null, change: null, direction: null },
    smc: { event: null, orderBlock: null, fvg: null },
    plan: null,
  };
}

export function macdCross(hist, j, direction) {
  const a = hist[j - 1];
  const b = hist[j];
  if (a == null || b == null) return false;
  return direction === 'LONG' ? a <= 0 && b > 0 : a >= 0 && b < 0;
}

export function wavetrendCross(wt1, wt2, j, direction, cfg) {
  const [a1, b1, a2, b2] = [wt1[j - 1], wt1[j], wt2[j - 1], wt2[j]];
  if (a1 == null || b1 == null || a2 == null || b2 == null) return false;
  if (direction === 'LONG') return a1 <= a2 && b1 > b2 && Math.min(a1, b1) <= -cfg.wtZone;
  return a1 >= a2 && b1 < b2 && Math.max(a1, b1) >= cfg.wtZone;
}

/** SL di belakang swing dengan penimbal ATR; null jika tiada pelan yang sah. */
export function computePlan(direction, entry, atrValue, swingPrice, cfg = CONFIG) {
  if (swingPrice == null || !(atrValue > 0)) return null;
  const sign = direction === 'LONG' ? 1 : -1;
  if (!(sign * (entry - swingPrice) > 0)) return null;
  let distance = sign * (entry - swingPrice) + cfg.slAtrBuffer * atrValue;
  if (distance > cfg.slMaxAtr * atrValue) return null;
  distance = Math.max(distance, cfg.slMinAtr * atrValue);
  const stop = entry - sign * distance;
  const target = entry + sign * cfg.targetR * distance;
  if (!(stop > 0) || !(target > 0)) return null;
  return { entry, stop, target, stopAtr: distance / atrValue, rr: cfg.targetR };
}

/** Indeks candle terakhir yang sudah tutup pada atau sebelum `closeAt`, atau -1. */
function lastClosedIndex(candles, ms, closeAt) {
  let lo = 0;
  let hi = candles.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (candles[mid].time + ms <= closeAt) lo = mid + 1;
    else hi = mid;
  }
  return lo - 1;
}

const contiguous = (candles, ms) => candles.every((c, i) => i === 0 || c.time - candles[i - 1].time === ms);

/** Potong kepada candle yang diketahui pada `closeAt`, dan semak kecukupan, jurang serta kesegaran. */
function prepare(candles, key, closeAt, cfg) {
  const { ms } = INTERVALS[key];
  const known = candles.slice(0, lastClosedIndex(candles, ms, closeAt) + 1);
  const label = key.toUpperCase();
  if (known.length < cfg.minCandles) return { error: `Data ${label} tidak mencukupi (${known.length}/${cfg.minCandles} candle).` };
  if (!contiguous(known, ms)) return { error: `Terdapat jurang masa dalam data ${label}.` };
  if (known.at(-1).time + ms !== Math.floor(closeAt / ms) * ms) return { error: `Data ${label} tertinggal.` };
  return { candles: known };
}

const biasOf = (price, average) => (price > average ? 'UP' : price < average ? 'DOWN' : null);

/**
 * Nilai isyarat pada candle M15 indeks `t`. Semua input mesti candle tertutup, susunan menaik.
 * Data selepas masa tutup candle `t` tidak digunakan.
 */
export function evaluate(m15All, h1All, h4All, cfg = CONFIG, t = m15All.length - 1) {
  if (t < 0 || t >= m15All.length) return emptyResult('Tiada candle M15.');
  const closeAt = m15All[t].time + INTERVALS.m15.ms;
  const sets = {};
  for (const [key, all] of [['m15', m15All.slice(0, t + 1)], ['h1', h1All], ['h4', h4All]]) {
    const p = prepare(all, key, closeAt, cfg);
    if (p.error) return emptyResult(p.error);
    sets[key] = p.candles;
  }

  const { m15 } = sets;
  const last = m15.length - 1;
  const closes = m15.map((c) => c.close);
  const price = closes[last];
  const bias = {};
  let ema200 = null;
  for (const key of ['h4', 'h1', 'm15']) {
    const values = sets[key].map((c) => c.close);
    const average = ema(values, cfg.emaPeriod).at(-1);
    bias[key] = biasOf(values.at(-1), average);
    if (key === 'm15') ema200 = average;
  }

  const atrValue = atr(m15, cfg.atrPeriod)[last];
  const { hist } = macd(closes, cfg.macdFast, cfg.macdSlow, cfg.macdSignal);
  const { wt1, wt2 } = wavetrend(m15, cfg.wtChannel, cfg.wtAverage, cfg.wtSignal);

  const result = {
    ...emptyResult(''),
    status: 'NO_SIGNAL',
    price,
    candleCloseTime: new Date(closeAt).toISOString(),
    bias,
    indicators: { ema200, atr14: atrValue, macdHist: hist[last], wt1: wt1[last], wt2: wt2[last] },
    // pengesahan sahaja: tidak digunakan dalam keputusan
    asi: asiAt(asi(m15, cfg.asiLimitMove), last, cfg.asiLookback),
  };

  const direction = Object.values(bias).every((b) => b === 'UP')
    ? 'LONG'
    : Object.values(bias).every((b) => b === 'DOWN') ? 'SHORT' : null;
  if (!direction) {
    result.reason = 'Bias EMA 200 H4, H1 dan M15 tidak sehala.';
    return result;
  }

  const s = swings(m15, cfg.swingLeft, cfg.swingRight);
  let event = null;
  for (let j = last; j > last - cfg.triggerLookback && j > 0; j--) {
    result.triggers.macd ||= macdCross(hist, j, direction);
    result.triggers.wavetrend ||= wavetrendCross(wt1, wt2, j, direction, cfg);
    event ||= structureEvent(m15, s, j, direction);
  }
  // silang yang sudah berbalik sebelum candle dinilai tidak lagi sah
  const sign = direction === 'LONG' ? 1 : -1;
  result.triggers.macd &&= sign * hist[last] > 0;
  result.triggers.wavetrend &&= sign * (wt1[last] - wt2[last]) > 0;
  result.triggers.structure = event !== null;
  result.smc = { event, orderBlock: orderBlock(m15, s, last, direction), fvg: fairValueGap(m15, last, direction) };

  const count = Object.values(result.triggers).filter(Boolean).length;
  if (count < cfg.minTriggers) {
    result.reason = `Bias ${direction}, tetapi pencetus tidak cukup (${count}/${cfg.minTriggers}).`;
    return result;
  }

  const long = direction === 'LONG';
  const swing = lastSwing(long ? s.lows : s.highs, last, (p) => (long ? p < price : p > price));
  // SL juga mesti melepasi hujung candle pencetus, contohnya sumbu sweep
  const recent = m15.slice(-cfg.triggerLookback);
  const level = swing && (long
    ? Math.min(swing.price, ...recent.map((c) => c.low))
    : Math.max(swing.price, ...recent.map((c) => c.high)));
  const plan = computePlan(direction, price, atrValue, level, cfg);
  if (!plan) {
    result.reason = `Bias ${direction} dengan ${count} pencetus, tetapi tiada SL struktur yang sah dalam ${cfg.slMaxAtr} ATR.`;
    return result;
  }
  return {
    ...result,
    status: 'SIGNAL',
    direction,
    reason: `${direction}: bias sehala dan ${count} pencetus pada candle M15 tertutup.`,
    plan,
  };
}
