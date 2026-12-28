import test from 'node:test';
import assert from 'node:assert/strict';
import { evaluate, computePlan, wavetrendCross, macdCross } from '../src/signal.js';
import { CONFIG } from '../src/config.js';
import { DUR, walk, series, mirror } from './helpers.js';

const N = 4800;
const START = 4200;

const run = (s, t) => evaluate(s.m15, s.h1, s.h4, CONFIG, t);

function findSignals() {
  for (let seed = 1; seed < 40; seed++) {
    const s = series(walk(seed, N));
    const hits = [];
    for (let t = START; t < N && hits.length < 8; t++) if (run(s, t).status === 'SIGNAL') hits.push(t);
    if (hits.length >= 3) return { s, hits };
  }
  throw new Error('tiada isyarat dalam data sintetik');
}
const { s: long, hits } = findSignals();
const short = series(mirror(long.m15));

test('SL: LONG dan SHORT berada di sebelah yang betul, had ATR dipatuhi', () => {
  // LONG: swing 96, ATR 2 -> stop 95.5, jarak 4.5, sasaran 100 + 9
  assert.deepEqual(computePlan('LONG', 100, 2, 96, CONFIG), { entry: 100, stop: 95.5, target: 109, stopAtr: 2.25, rr: 2 });
  assert.deepEqual(computePlan('SHORT', 100, 2, 104, CONFIG), { entry: 100, stop: 104.5, target: 91, stopAtr: 2.25, rr: 2 });
  // terlalu dekat -> dilebarkan kepada 1 ATR
  assert.equal(computePlan('LONG', 100, 2, 99.9, CONFIG).stop, 98);
  assert.equal(computePlan('SHORT', 100, 2, 100.1, CONFIG).stop, 102);
  // > 3 ATR, tiada swing, swing di sebelah salah, ATR 0
  assert.equal(computePlan('LONG', 100, 2, 90, CONFIG), null);
  assert.equal(computePlan('SHORT', 100, 2, 110, CONFIG), null);
  assert.equal(computePlan('LONG', 100, 2, null, CONFIG), null);
  assert.equal(computePlan('LONG', 100, 2, 101, CONFIG), null);
  assert.equal(computePlan('LONG', 100, 0, 96, CONFIG), null);
});

test('silang MACD dan WaveTrend mengikut arah dan zon', () => {
  assert.equal(macdCross([-1, 1], 1, 'LONG'), true);
  assert.equal(macdCross([1, -1], 1, 'SHORT'), true);
  assert.equal(macdCross([1, 2], 1, 'LONG'), false);
  assert.equal(macdCross([null, 2], 1, 'LONG'), false);
  assert.equal(wavetrendCross([-60, -50], [-55, -54], 1, 'LONG', CONFIG), true); // zon pada candle sebelum
  assert.equal(wavetrendCross([-40, -30], [-35, -36], 1, 'LONG', CONFIG), false); // luar zon
  assert.equal(wavetrendCross([60, 50], [55, 54], 1, 'SHORT', CONFIG), true);
});

test('isyarat LONG: struktur pelan', () => {
  for (const t of hits) {
    const r = run(long, t);
    assert.equal(r.direction, 'LONG');
    assert.deepEqual(r.bias, { h4: 'UP', h1: 'UP', m15: 'UP' });
    assert.ok(Object.values(r.triggers).filter(Boolean).length >= CONFIG.minTriggers);
    assert.ok(r.plan.stop < r.plan.entry && r.plan.target > r.plan.entry);
    assert.ok(r.plan.stopAtr >= 1 - 1e-9 && r.plan.stopAtr <= 3 + 1e-9);
  }
});

test('isyarat SHORT ialah cerminan tepat LONG', () => {
  for (const t of hits) {
    const a = run(long, t);
    const b = run(short, t);
    assert.equal(b.status, 'SIGNAL');
    assert.equal(b.direction, 'SHORT');
    assert.ok(b.plan.stop > b.plan.entry && b.plan.target < b.plan.entry);
    assert.ok(Math.abs(a.plan.stop + b.plan.stop - 3000) < 1e-6);
    assert.ok(Math.abs(a.asi.change + b.asi.change) < 1e-6);
    assert.deepEqual(a.triggers, b.triggers);
  }
});

test('ASI tidak mengubah keputusan', () => {
  for (const t of hits) {
    const other = evaluate(long.m15, long.h1, long.h4, { ...CONFIG, asiLimitMove: 1000, asiLookback: 1 }, t);
    const { asi: _a, ...a } = run(long, t);
    const { asi: _b, ...b } = other;
    assert.deepEqual(a, b);
  }
});

const until = (cs, dur, closeAt) => cs.filter((c) => c.time + dur <= closeAt);

test('anti-repainting: prefix = data penuh, termasuk penjajaran H1/H4', () => {
  // setiap t dalam 2 kitaran H4 penuh, ditambah semua bar berisyarat
  const points = new Set([...hits, ...Array.from({ length: 33 }, (_, i) => START + i)]);
  for (const s of [long, short]) {
    for (const t of points) {
      const closeAt = s.m15[t].time + DUR.m15;
      const prefix = evaluate(s.m15.slice(0, t + 1), until(s.h1, DUR.h1, closeAt), until(s.h4, DUR.h4, closeAt), CONFIG);
      assert.deepEqual(run(s, t), prefix, `bar ${t}`);
    }
  }
});

test('anti-repainting: candle HTF yang tutup selepas M15 dinilai diabaikan', () => {
  const t = hits[0];
  const closeAt = long.m15[t].time + DUR.m15;
  const poison = (cs, dur) => cs.map((c) => (c.time + dur > closeAt ? { ...c, open: 1, high: 1, low: 1, close: 1 } : c));
  assert.deepEqual(evaluate(long.m15, poison(long.h1, DUR.h1), poison(long.h4, DUR.h4), CONFIG, t), run(long, t));
});

test('data kurang: NO_DATA, nilai null', () => {
  const r = evaluate(long.m15.slice(0, 100), long.h1, long.h4, CONFIG);
  assert.equal(r.status, 'NO_DATA');
  assert.equal(r.plan, null);
  assert.equal(r.indicators.ema200, null);
  assert.deepEqual(r.asi, { value: null, change: null, direction: null });
  assert.equal(evaluate([], [], [], CONFIG).status, 'NO_DATA');
  assert.equal(evaluate(long.m15, long.h1, long.h4.slice(0, 259), CONFIG).status, 'NO_DATA');
});

test('jurang masa dan HTF tertinggal: NO_DATA', () => {
  const gap = (cs, i) => cs.filter((_, k) => k !== i);
  assert.equal(evaluate(gap(long.m15, 4000), long.h1, long.h4, CONFIG).status, 'NO_DATA');
  assert.equal(evaluate(long.m15, gap(long.h1, 900), long.h4, CONFIG).status, 'NO_DATA');
  assert.equal(evaluate(long.m15, long.h1, long.h4.slice(0, -2), CONFIG).status, 'NO_DATA');
});

test('harga rata dan volum sifar: tiada isyarat', () => {
  const flat = series(walk(1, N).map((c) => ({ ...c, open: 50.1, high: 50.1, low: 50.1, close: 50.1, volume: 0 })));
  const r = evaluate(flat.m15, flat.h1, flat.h4, CONFIG);
  assert.equal(r.status, 'NO_SIGNAL');
  assert.equal(r.direction, null);
  assert.equal(r.plan, null);
  assert.equal(r.indicators.wt1, null);
  assert.deepEqual(r.asi, { value: 0, change: 0, direction: null });
});

test('silang MACD/WaveTrend yang sudah berbalik tidak dikira sebagai pencetus', () => {
  let checked = 0;
  for (let t = START; t < N; t++) {
    const r = run(long, t);
    const sign = r.bias.m15 === 'UP' ? 1 : -1;
    const { macdHist, wt1, wt2 } = r.indicators;
    if (r.triggers.macd) { checked++; assert.ok(sign * macdHist > 0, `t=${t}`); }
    if (r.triggers.wavetrend) assert.ok(sign * (wt1 - wt2) > 0, `t=${t}`);
  }
  assert.ok(checked > 0);
});

test('SL melepasi hujung candle pencetus', () => {
  let checked = 0;
  for (const [set, sign] of [[long, 1], [short, -1]]) {
    for (const t of hits) {
      const { plan } = run(set, t);
      for (const c of set.m15.slice(t - CONFIG.triggerLookback + 1, t + 1)) {
        checked++;
        assert.ok(sign * ((sign === 1 ? c.low : c.high) - plan.stop) > 0, `t=${t}`);
      }
    }
  }
  assert.ok(checked > 0);
});
