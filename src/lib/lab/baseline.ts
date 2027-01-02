/**
 * What the shape of a trade earns without a signal. Every signal is traded again many times with its own direction, entry,
 * stop, targets, holding time and costs: on prices without a trend, and at other times of the same pair. What is left
 * after that is the work of the signal. Pure; it changes nothing and no rule reads it.
 */
import { type Timeframe, TF_MS } from "@/lib/config";
import { barOf } from "@/lib/engine/opportunity";
import { newTrade, type PriceBar, stepTrade, type TradePlan, type TradeState } from "@/lib/engine/trade";
import type { CandleLike } from "@/lib/indicators/core";
import { addTrade, belief, errorOf, type Tally } from "./tally";

export const DRAWS = 100;
export const BLOCK = 12;
export const PAST = 500;
/** With fewer candles than this before it, a signal has no fair set of moves to draw from. */
const LEAST = 200;

/** Average of the draws that were filled. */
export type Draws = { n: number; r: number; wins: number; tp1: number };
const empty = (): Draws => ({ n: 0, r: 0, wins: 0, tp1: 0 });
function add(d: Draws, st: TradeState) {
  if (st.phase !== "CLOSED" || st.fill === null || st.r === null) return;
  d.n++;
  d.r += st.r;
  if (st.r > 0) d.wins++;
  if (st.tpHit > 0) d.tp1++;
}
const averaged = (d: Draws): Draws | null => (d.n ? { n: d.n, r: d.r / d.n, wins: d.wins / d.n, tp1: d.tp1 / d.n } : null);

/** A generator of its own for each signal, so that the order in which pairs are worked through changes nothing. */
export function dice(key: string): () => number {
  let a = 0x811c9dc5;
  for (let i = 0; i < key.length; i++) a = Math.imul(a ^ key.charCodeAt(i), 0x01000193);
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Open, high, low and close of a candle against the close before it, as logarithms. */
export type Move = [o: number, h: number, l: number, c: number];

/**
 * The candles before a signal as moves of the size that was normal at the signal, shifted so that the price goes nowhere
 * on average. Only candles up to the signal are read, and none from a time when the pair stood still (ATR under `least` percent).
 */
export function trendless(candles: CandleLike[], atr: number[], index: number, least = 0, past = PAST): Move[] {
  const now = atr[index] / candles[index].close;
  const out: Move[] = [];
  for (let k = Math.max(1, index - past + 1); k <= index; k++) {
    const before = candles[k - 1].close, scale = now / (atr[k - 1] / before);
    if (!Number.isFinite(scale) || scale <= 0 || (atr[k - 1] / before) * 100 < least) continue;
    const c = candles[k];
    out.push([Math.log(c.open / before) * scale, Math.log(c.high / before) * scale, Math.log(c.low / before) * scale, Math.log(c.close / before) * scale]);
  }
  const drift = Math.log(out.reduce((a, m) => a + Math.exp(m[3]), 0) / (out.length || 1));
  // Taken out evenly over the candle: none of it at the open, half by the time of a high or low, all at the close.
  return out.map(([o, h, l, c]): Move => [o, Math.max(h - drift / 2, o, c - drift), Math.min(l - drift / 2, o, c - drift), c - drift]);
}

const barsNeeded = (plan: TradePlan, step: number) => Math.ceil((plan.entryExpiresMs - plan.confirmedMs + plan.maxHoldMs) / step) + 2;

/** The plan on prices drawn in blocks from `moves`, starting from the close of the signal candle. */
export function onTrendless(plan: TradePlan, close: number, moves: Move[], tf: Timeframe, costPct: number, rnd: () => number, draws = DRAWS, block = BLOCK): Draws | null {
  if (moves.length < LEAST) return null;
  const step = TF_MS[tf], most = barsNeeded(plan, step), sum = empty();
  for (let d = 0; d < draws; d++) {
    let st = newTrade(), p = close, at = 0;
    for (let k = 0; k < most && st.phase !== "CLOSED"; k++) {
      if (k % block === 0) at = Math.floor(rnd() * moves.length);
      // Blocks run on from the last candle to the first: otherwise those at the ends are drawn less and a trend is left.
      const m = moves[(at + (k % block)) % moves.length], openMs = plan.confirmedMs + k * step;
      const bar: PriceBar = { openMs, closeMs: openMs + step - 1, open: p * Math.exp(m[0]), high: p * Math.exp(m[1]), low: p * Math.exp(m[2]), close: p * Math.exp(m[3]) };
      st = stepTrade(plan, st, bar, costPct);
      p = bar.close;
    }
    add(sum, st);
  }
  return averaged(sum);
}

/**
 * Candles at which a plan may be opened: inside the study, with room to end before `endMs`, and with an ATR in percent
 * that the finder accepts. A halted pair stands still in the archive, and a stop sized by its ATR would be no distance.
 */
export function places(candles: CandleLike[], atr: number[], [least, most]: [number, number], inside: (ms: number) => boolean, room: number, endMs: number): number[] {
  const out: number[] = [];
  const fits = (i: number) => { const a = (atr[i] / candles[i].close) * 100; return a >= least && a <= most; };
  for (let i = 0; i + room < candles.length; i++) if (fits(i) && inside(candles[i].closeTimeMs + 1) && candles[i + room].closeTimeMs < endMs) out.push(i);
  return out;
}
export const roomFor = (plan: TradePlan, tf: Timeframe) => barsNeeded(plan, TF_MS[tf]);

/** The same plan from another close: every distance, that of a waiting entry included, grows with ATR. */
export function movedTo(p: TradePlan, from: CandleLike, to: CandleLike, scale: number): TradePlan | null {
  if (!Number.isFinite(scale) || scale <= 0) return null;
  const level = (v: number) => to.close + (v - from.close) * scale, later = to.closeTimeMs - from.closeTimeMs;
  const tp = p.tp.map(level) as [number, number, number], stop = level(p.stop);
  if (stop <= 0 || tp[2] <= 0) return null;
  return { ...p, trail: p.trail ? p.trail * scale : null, entry: level(p.entry), zoneLow: level(p.zoneLow), zoneHigh: level(p.zoneHigh), stop, tp, confirmedMs: p.confirmedMs + later, entryExpiresMs: p.entryExpiresMs + later };
}

/** The plan at other times of the same pair, at the costs in R of the signal: what is compared is the time, not the ATR. A waiting entry is withdrawn when the structure turns, as the finder does. */
export function atOtherTimes(plan: TradePlan, index: number, candles: CandleLike[], atr: number[], turned: ArrayLike<unknown>, where: number[], costPct: number, rnd: () => number, draws = DRAWS): Draws | null {
  if (where.length < LEAST) return null;
  const sum = empty();
  for (let d = 0; d < draws; d++) {
    const i = where[Math.floor(rnd() * where.length)];
    const scale = atr[i] / atr[index], moved = movedTo(plan, candles[index], candles[i], scale);
    if (!moved) continue;
    const costs = (costPct * scale * candles[index].close) / candles[i].close;
    let st = newTrade();
    for (let j = i + 1; j < candles.length && st.phase !== "CLOSED"; j++) {
      st = stepTrade(moved, st, barOf(candles[j]), costs);
      if (st.phase === "PENDING" && turned[j]) break;
    }
    add(sum, st);
  }
  return averaged(sum);
}

/** One filled signal beside its two baselines. Results are in R after costs. */
export type Row = {
  symbol: string; long: boolean; at: number; exit: number; r: number; tp1: boolean; /** Costs in R. */ cost: number;
  /** What the recorded funding rates cost over the trade in R, or null where a month is missing. */ funding: number | null;
  strategy: string; regime: string; trendless: Draws | null; otherTimes: Draws | null;
};
export type Result = {
  trades: number; net: number; gross: number; low: number | null; high: number | null; wins: number; tp1: number;
  baseline: { net: number; wins: number; tp1: number };
  /** Signal less baseline, trade by trade. */
  edge: number; edgeLow: number | null; edgeHigh: number | null; ahead: number | null; halves: [number, number];
};

/** The signals against one of their baselines. Weeks are resampled whole, because trades of one week share one market. */
export function against(rows: Row[], which: "trendless" | "otherTimes", middle: number): Result | null {
  const list = rows.filter((x) => x[which]);
  if (!list.length) return null;
  const own: Tally = {}, less: Tally = {};
  for (const x of list) { addTrade(own, x.at, x.r, 1); addTrade(less, x.at, x.r - (x[which] as Draws).r, 1); }
  const mean = (f: (x: Row) => number, l = list) => l.reduce((a, x) => a + f(x), 0) / (l.length || 1);
  const gap = (x: Row) => x.r - (x[which] as Draws).r, e = errorOf(own), d = errorOf(less), net = mean((x) => x.r), edge = mean(gap);
  const around = (m: number, se: number | null, side: number) => (se === null ? null : m + side * 1.96 * se);
  return {
    trades: list.length, net, gross: mean((x) => x.r + x.cost), low: around(net, e, -1), high: around(net, e, 1), wins: mean((x) => +(x.r > 0)), tp1: mean((x) => +x.tp1),
    baseline: { net: mean((x) => (x[which] as Draws).r), wins: mean((x) => (x[which] as Draws).wins), tp1: mean((x) => (x[which] as Draws).tp1) },
    edge, edgeLow: around(edge, d, -1), edgeHigh: around(edge, d, 1), ahead: belief(less, null, 10_000),
    halves: [mean(gap, list.filter((x) => x.at < middle)), mean(gap, list.filter((x) => x.at >= middle))],
  };
}
