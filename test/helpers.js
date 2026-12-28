export const DUR = { m15: 900_000, h1: 3_600_000, h4: 14_400_000 };
export const T0 = 1_700_006_400_000 - (1_700_006_400_000 % DUR.h4);

export const bar = (time, open, high, low, close, volume = 1) => ({ time, open, high, low, close, volume });

/** Candle daripada [high, low, close, open = close]. */
export const bars = (rows, dur = DUR.m15) => rows.map(([h, l, c, o = c], i) => bar(T0 + i * dur, o, h, l, c));

function prng(seed) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Jalan rawak deterministik dengan hanyutan menaik. */
export function walk(seed, n, drift = 0.08) {
  const rnd = prng(seed);
  const out = [];
  let prev = 1000;
  for (let i = 0; i < n; i++) {
    const open = prev;
    const close = open + (rnd() - 0.5) * 6 + drift;
    const high = Math.max(open, close) + rnd() * 2;
    const low = Math.min(open, close) - rnd() * 2;
    out.push(bar(T0 + i * DUR.m15, open, high, low, close));
    prev = close;
  }
  return out;
}

export function aggregate(m15, dur) {
  const size = dur / DUR.m15;
  const out = [];
  for (let i = 0; i + size <= m15.length; i += size) {
    const g = m15.slice(i, i + size);
    out.push(bar(g[0].time, g[0].open, Math.max(...g.map((c) => c.high)), Math.min(...g.map((c) => c.low)), g.at(-1).close, size));
  }
  return out;
}

export const series = (m15) => ({ m15, h1: aggregate(m15, DUR.h1), h4: aggregate(m15, DUR.h4) });

export const mirror = (cs, k = 3000) =>
  cs.map((c) => bar(c.time, k - c.open, k - c.low, k - c.high, k - c.close, c.volume));
