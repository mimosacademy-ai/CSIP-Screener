// SMC. Swing hanya boleh digunakan selepas bar pengesahannya (confirmedAt) tutup.

/** Pivot: melebihi semua bar kiri, dan tidak diatasi oleh mana-mana bar kanan. */
export function swings(candles, left, right) {
  const highs = [];
  const lows = [];
  for (let i = left; i + right < candles.length; i++) {
    let isHigh = true;
    let isLow = true;
    for (let k = i - left; k <= i + right; k++) {
      if (k === i) continue;
      const c = candles[k];
      if (k < i ? c.high >= candles[i].high : c.high > candles[i].high) isHigh = false;
      if (k < i ? c.low <= candles[i].low : c.low < candles[i].low) isLow = false;
    }
    if (isHigh) highs.push({ index: i, confirmedAt: i + right, price: candles[i].high });
    if (isLow) lows.push({ index: i, confirmedAt: i + right, price: candles[i].low });
  }
  return { highs, lows };
}

/** Swing terkini yang sudah disahkan pada bar `t` dan memenuhi `accept`. */
export function lastSwing(list, t, accept = () => true) {
  for (let i = list.length - 1; i >= 0; i--) {
    if (list[i].confirmedAt <= t && accept(list[i].price)) return list[i];
  }
  return null;
}

/** true jika close pada bar j ialah close pertama yang menembusi swing tersebut. */
function firstBreak(candles, swing, j, long) {
  const beyond = (c) => (long ? c.close > swing.price : c.close < swing.price);
  if (!beyond(candles[j])) return false;
  for (let k = swing.index + 1; k < j; k++) if (beyond(candles[k])) return false;
  return true;
}

/** 'SWEEP' | 'BOS' | null pada bar j, berbanding swing terkini yang disahkan sebelum j. */
export function structureEvent(candles, s, j, direction) {
  const long = direction === 'LONG';
  const c = candles[j];
  const broken = lastSwing(long ? s.highs : s.lows, j - 1);
  if (broken && firstBreak(candles, broken, j, long)) return 'BOS';

  const swept = lastSwing(long ? s.lows : s.highs, j - 1);
  if (!swept) return null;
  const wickThrough = long ? c.low < swept.price && c.close > swept.price : c.high > swept.price && c.close < swept.price;
  if (!wickThrough) return null;
  // swing yang sudah ditutup melepasinya bukan lagi kecairan
  for (let k = swept.index + 1; k < j; k++) {
    if (long ? candles[k].close < swept.price : candles[k].close > swept.price) return null;
  }
  return 'SWEEP';
}

/** Zon disentuh oleh mana-mana bar dalam (from, t]. */
function mitigated(candles, zone, from, t, long) {
  for (let k = from + 1; k <= t; k++) {
    if (long ? candles[k].low <= zone.high : candles[k].high >= zone.low) return true;
  }
  return false;
}

/** OB belum dimitigasi: candle berlawanan arah terakhir sebelum BOS. */
export function orderBlock(candles, s, t, direction) {
  const long = direction === 'LONG';
  const pivots = long ? s.highs : s.lows;
  for (let j = t; j > 0; j--) {
    const swing = lastSwing(pivots, j - 1);
    if (!swing || !firstBreak(candles, swing, j, long)) continue;
    for (let k = j - 1; k >= swing.index; k--) {
      const c = candles[k];
      if (long ? c.close < c.open : c.close > c.open) {
        const zone = { low: c.low, high: c.high };
        if (!mitigated(candles, zone, j, t, long)) return zone;
        break;
      }
    }
  }
  return null;
}

/** FVG tiga candle yang belum disentuh. */
export function fairValueGap(candles, t, direction) {
  const long = direction === 'LONG';
  for (let k = t; k >= 2; k--) {
    const a = candles[k - 2];
    const c = candles[k];
    if (long ? c.low <= a.high : c.high >= a.low) continue;
    const zone = long ? { low: a.high, high: c.low } : { low: c.high, high: a.low };
    if (!mitigated(candles, zone, k, t, long)) return zone;
  }
  return null;
}
