import test from 'node:test';
import assert from 'node:assert/strict';
import { swings, structureEvent, lastSwing, orderBlock, fairValueGap } from '../src/structure.js';
import { bars } from './helpers.js';

// swing kiri=2 kanan=2
const base = [[12, 10, 11], [11, 9, 10], [10, 5, 9], [11, 8, 10], [12, 9, 11]];

test('swing hanya wujud selepas bar kanan tutup', () => {
  const s = swings(bars(base), 2, 2);
  assert.deepEqual(s.lows, [{ index: 2, confirmedAt: 4, price: 5 }]);
  assert.equal(lastSwing(s.lows, 3), null);
  assert.equal(lastSwing(s.lows, 4).price, 5);
  assert.deepEqual(swings(bars(base.slice(0, 4)), 2, 2).lows, []);
});

test('harga rata tiada swing', () => {
  assert.deepEqual(swings(bars(Array(30).fill([5, 5, 5])), 2, 2), { highs: [], lows: [] });
});

test('liquidity sweep LONG: sumbu tembus, close kembali di atas', () => {
  const cs = bars([...base, [11, 4, 8]]);
  const s = swings(cs, 2, 2);
  assert.equal(structureEvent(cs, s, 5, 'LONG'), 'SWEEP');
  assert.equal(structureEvent(cs, s, 5, 'SHORT'), null);
});

const up = [[10, 8, 9], [11, 9, 10], [15, 10, 11], [12, 9, 10], [11, 8, 9, 10], [17, 10, 16, 10]];

test('BOS LONG: close pertama di atas swing high', () => {
  const cs = bars([...up, [18, 15, 17]]);
  const s = swings(cs, 2, 2);
  assert.equal(structureEvent(cs, s, 5, 'LONG'), 'BOS');
  assert.equal(structureEvent(cs, s, 6, 'LONG'), null);
});

test('order block = candle menurun terakhir sebelum BOS, sehingga disentuh', () => {
  const cs = bars([...up, [18, 15.5, 17]]);
  assert.deepEqual(orderBlock(cs, swings(cs, 2, 2), 6, 'LONG'), { low: 8, high: 11 });
  const touched = bars([...up, [18, 10.5, 17]]);
  assert.equal(orderBlock(touched, swings(touched, 2, 2), 6, 'LONG'), null);
});

test('FVG belum dimitigasi dan selepas disentuh', () => {
  const cs = bars([[10, 8, 9], [14, 9, 13], [16, 12, 15]]);
  assert.deepEqual(fairValueGap(cs, 2, 'LONG'), { low: 10, high: 12 });
  assert.equal(fairValueGap(cs, 2, 'SHORT'), null);
  assert.equal(fairValueGap(bars([[10, 8, 9], [14, 9, 13], [16, 12, 15], [15, 10, 14]]), 3, 'LONG'), null);
});
