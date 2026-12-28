import test from 'node:test';
import assert from 'node:assert/strict';
import { ema, atr, macd, wavetrend, asi, asiAt } from '../src/indicators.js';
import { bars, walk } from './helpers.js';

// Semua nilai rujukan dikira dengan tangan (pecahan), bukan daripada kod yang diuji.
const close = (actual, expected) => {
  assert.equal(actual.length, expected.length);
  expected.forEach((e, i) => {
    if (e === null) assert.equal(actual[i], null, `indeks ${i}`);
    else assert.ok(Math.abs(actual[i] - e) < 1e-9, `indeks ${i}: ${actual[i]} != ${e}`);
  });
};

test('EMA: seed SMA, warm-up null', () => {
  close(ema([2, 4, 9, 3, 11], 3), [null, null, 5, 4, 7.5]);
  close(ema([1, 2], 3), [null, null]);
  close(ema([], 3), []);
});

test('EMA harga rata kekal tepat', () => {
  assert.ok(ema(Array(300).fill(100.1), 200).slice(199).every((v) => v === 100.1));
});

test('ATR Wilder dengan gap harga', () => {
  // TR: 2 (h-l), 4 (|h - c_lama|), 6 (|l - c_lama|), 3, 1
  const cs = bars([[11, 9, 10], [14, 12, 13], [10, 7, 8], [11, 9, 10], [10.5, 9.5, 10]]);
  // seed (2+4+6)/3 = 4; (4*2+3)/3 = 11/3; (11/3*2+1)/3 = 25/9
  close(atr(cs, 3), [null, null, 4, 11 / 3, 25 / 9]);
});

test('MACD 2/3/2', () => {
  const r = macd([1, 2, 4, 8, 16], 2, 3, 2);
  close(r.line, [null, null, 5 / 6, 11 / 9, 239 / 108]);
  close(r.signal, [null, null, null, 37 / 36, 589 / 324]);
  close(r.hist, [null, null, null, 7 / 36, 32 / 81]);
});

test('WaveTrend 2/2/2', () => {
  const cs = bars([10, 12, 11, 15, 14].map((p) => [p, p, p]));
  const r = wavetrend(cs, 2, 2, 2);
  const a = 800 / 19;
  const b = a + (2 / 3) * (400 / 23 - a);
  close(r.wt1, [null, null, null, a, b]);
  close(r.wt2, [null, null, null, null, (a + b) / 2]);
});

test('WaveTrend harga rata: tiada data, bukan 0', () => {
  const r = wavetrend(bars(Array(80).fill([5, 5, 5])), 10, 21, 4);
  assert.ok(r.wt1.every((v) => v === null) && r.wt2.every((v) => v === null));
});

// [high, low, close, open]
const asiBars = bars([
  [11.5, 9.5, 11, 10],
  [15, 13, 14, 13.5], // a terbesar: R = 4 - 1 + 0.25 = 3.25, K = 4
  [11, 9, 10, 10.5], //  b terbesar: R = 5 - 1.5 + 0.125 = 3.625, K = 5
  [13, 8, 12, 9], //     c terbesar: R = 5 + 0.125 = 5.125, K = 3
]);
const si = [280 / 13, -825 / 29, 405 / 41];

test('ASI: tiga cabang R dengan limit move 10', () => {
  close(asi(asiBars, 10).si, [null, ...si]);
  close(asi(asiBars, 10).line, [null, si[0], si[0] + si[1], si[0] + si[1] + si[2]]);
});

test('ASI: R = 0 memberi SI = 0', () => {
  const flat = bars(Array(4).fill([12, 12, 12]));
  assert.deepEqual(asi(flat, 10).si, [null, 0, 0, 0]);
  assert.deepEqual(asiAt(asi(flat, 10), 3, 2), { value: 0, change: 0, direction: null });
});

test('ASI: change, arah dan data tidak cukup', () => {
  const r = asiAt(asi(asiBars, 10), 3, 2);
  assert.ok(Math.abs(r.change - (si[1] + si[2])) < 1e-9);
  assert.equal(r.direction, 'DOWN');
  assert.deepEqual(asiAt(asi(asiBars, 10), 1, 2), { value: si[0] && asi(asiBars, 10).line[1], change: null, direction: null });
  assert.deepEqual(asiAt(asi(asiBars.slice(0, 1), 10), 0, 5), { value: null, change: null, direction: null });
});

test('ASI: prefix sama, dan change tidak berubah apabila candle awal dibuang', () => {
  const cs = walk(7, 200);
  const full = asi(cs, 10);
  for (let t = 10; t < 200; t += 7) {
    assert.deepEqual(asiAt(asi(cs.slice(0, t + 1), 10), t, 5), asiAt(full, t, 5));
    for (const drop of [1, 3]) {
      const trimmed = asiAt(asi(cs.slice(drop), 10), t - drop, 5);
      assert.equal(trimmed.change, asiAt(full, t, 5).change);
    }
  }
});
