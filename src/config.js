// Semua nilai ialah titik mula yang belum diuji keuntungannya.
export const CONFIG = Object.freeze({
  emaPeriod: 200,
  macdFast: 12,
  macdSlow: 26,
  macdSignal: 9,
  atrPeriod: 14,
  wtChannel: 10,
  wtAverage: 21,
  wtSignal: 4,
  wtZone: 53,
  asiLimitMove: 10, // Limit Move Value T (unit harga), bukan tempoh
  asiLookback: 5,
  swingLeft: 5,
  swingRight: 5,
  slAtrBuffer: 0.25,
  slMinAtr: 1,
  slMaxAtr: 3,
  targetR: 2,
  triggerLookback: 3,
  minTriggers: 2,
  minCandles: 260,
  universeSize: 20,
});

export const INTERVALS = Object.freeze({
  m15: { api: '15M', ms: 900_000 },
  h1: { api: '60M', ms: 3_600_000 },
  h4: { api: '4H', ms: 14_400_000 },
});

export const NETWORK = Object.freeze({
  baseUrl: 'https://api.pionex.com/api/v1/market',
  klineLimit: 500,
  historyPages: 2, // 1000 candle: baki pemberat seed EMA 200 kira-kira 0.03%
  maxHistoryEntries: 300,
  concurrency: 5,
  timeoutMs: 10_000,
  settleMs: 2_000, // Pionex masih mengubah candle sejurus selepas tutup
  minIntervalMs: 110, // jarak antara permintaan supaya tidak melepasi had kadar
  cacheMs: 30_000,
});
