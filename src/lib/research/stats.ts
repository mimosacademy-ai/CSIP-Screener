/** Statistics of finished trades. Pure, and the same for every strategy, so that two results can be compared. */
import type { MarketRegime } from "@/lib/intel/regime";
import { seeded } from "@/lib/learning/patterns";

/** One closed trade, as small as a study needs it. */
export type T = {
  symbol: string;
  long: boolean;
  /** Close of the candle that gave the signal. */
  at: number;
  exit: number;
  /** Result after costs, in R. */
  r: number;
  /** Distance from entry to stop in percent of the entry. Costs in R follow from it. */
  risk: number;
  hold: number;
  regime: MarketRegime;
  score?: number;
};

const WEEK = 7 * 86_400_000;
const weekOf = (t: T) => Math.floor(t.at / WEEK);
const mean = (v: number[]) => (v.length ? v.reduce((a, b) => a + b, 0) / v.length : 0);

export type Metrics = {
  trades: number;
  /** Average result after costs: the measure everything is ranked by. */
  expectancy: number;
  /** The same before costs. */
  gross: number;
  totalR: number;
  winRate: number | null;
  averageWin: number | null;
  averageLoss: number | null;
  profitFactor: number | null;
  /** Deepest fall of the running total, in R. */
  maxDrawdown: number;
  /** Total result over the deepest fall. */
  recovery: number | null;
  /** Average weekly result over its spread. */
  sharpeWeekly: number | null;
  /** The same with only the losing weeks in the spread. */
  sortinoWeekly: number | null;
  losingStreak: number;
  averageHold: number;
  perWeek: number;
  /** Share of weeks that ended above zero. */
  goodWeeks: number | null;
};

export function metrics(list: T[], costPct: number): Metrics {
  const t = [...list].sort((a, b) => a.exit - b.exit);
  let total = 0, peak = 0, fall = 0, streak = 0, worst = 0;
  for (const x of t) {
    total += x.r;
    peak = Math.max(peak, total);
    fall = Math.max(fall, peak - total);
    streak = x.r <= 0 ? streak + 1 : 0;
    worst = Math.max(worst, streak);
  }
  const up = t.filter((x) => x.r > 0).map((x) => x.r);
  const down = t.filter((x) => x.r <= 0).map((x) => x.r);
  const weeks = new Map<number, number>();
  if (t.length) for (let w = Math.min(...t.map(weekOf)); w <= Math.max(...t.map(weekOf)); w++) weeks.set(w, 0);
  for (const x of t) weeks.set(weekOf(x), (weeks.get(weekOf(x)) as number) + x.r);
  const w = [...weeks.values()];
  const m = mean(w);
  const spread = (v: number[]) => Math.sqrt(mean(v.map((x) => x * x)));
  const sd = spread(w.map((x) => x - m));
  const sdDown = spread(w.map((x) => Math.min(0, x)));
  const lost = -down.reduce((a, b) => a + b, 0);
  return {
    trades: t.length, expectancy: mean(t.map((x) => x.r)), gross: mean(t.map((x) => x.r + costPct / x.risk)), totalR: total,
    winRate: t.length ? up.length / t.length : null, averageWin: up.length ? mean(up) : null, averageLoss: down.length ? mean(down) : null,
    profitFactor: lost > 0 ? up.reduce((a, b) => a + b, 0) / lost : null, maxDrawdown: fall, recovery: fall > 0 ? total / fall : null,
    sharpeWeekly: w.length > 3 && sd > 0 ? m / sd : null, sortinoWeekly: w.length > 3 && sdDown > 0 ? m / sdDown : null,
    losingStreak: worst, averageHold: mean(t.map((x) => x.hold)), perWeek: w.length ? t.length / w.length : 0, goodWeeks: w.length ? w.filter((x) => x > 0).length / w.length : null,
  };
}

/** The same trades at other costs. An exit does not depend on what it costs, so nothing has to be replayed. */
export const atCost = (list: T[], from: number, to: number): T[] => list.map((x) => ({ ...x, r: x.r + (from - to) / x.risk }));

/** Trades of one week share one market, so whole weeks are drawn. Returns the sum and count of each week. */
function byWeek(list: T[]): Map<number, [number, number]> {
  const out = new Map<number, [number, number]>();
  for (const x of list) {
    const k = out.get(weekOf(x)) ?? [0, 0];
    out.set(weekOf(x), [k[0] + x.r, k[1] + 1]);
  }
  return out;
}

export type Belief = { above: number; low: number; high: number };
/** Share of weekly resamples with an average above zero, and the middle 95% of the averages. Null with under eight weeks. */
export function believe(list: T[], rounds = 2000): Belief | null {
  const weeks = [...byWeek(list).values()];
  if (weeks.length < 8) return null;
  const rnd = seeded();
  const means: number[] = [];
  for (let k = 0; k < rounds; k++) {
    let r = 0, n = 0;
    for (let i = 0; i < weeks.length; i++) {
      const [a, b] = weeks[Math.floor(rnd() * weeks.length)];
      r += a;
      n += b;
    }
    means.push(r / n);
  }
  means.sort((a, b) => a - b);
  return { above: means.filter((m) => m > 0).length / rounds, low: means[Math.floor(rounds * 0.025)], high: means[Math.floor(rounds * 0.975)] };
}

/** Share of weekly resamples in which `a` averages above `b`. */
export function beats(a: T[], b: T[], rounds = 2000): number | null {
  const [wa, wb] = [byWeek(a), byWeek(b)];
  const weeks = [...new Set([...wa.keys(), ...wb.keys()])];
  if (weeks.length < 8 || !a.length || !b.length) return null;
  const rnd = seeded();
  let wins = 0;
  for (let k = 0; k < rounds; k++) {
    let ar = 0, an = 0, br = 0, bn = 0;
    for (let i = 0; i < weeks.length; i++) {
      const w = weeks[Math.floor(rnd() * weeks.length)];
      const [x, y] = [wa.get(w), wb.get(w)];
      if (x) { ar += x[0]; an += x[1]; }
      if (y) { br += y[0]; bn += y[1]; }
    }
    if (an && bn && ar / an > br / bn) wins++;
  }
  return wins / rounds;
}

export type MonteCarlo = { rounds: number; medianDrawdown: number; drawdown95: number; losingStreak95: number; endsBelowZero: number };
/** The same results in other orders. It shows how deep a fall chance alone could make, not whether the edge is real. */
export function monteCarlo(list: T[], rounds = 1000): MonteCarlo | null {
  if (list.length < 20) return null;
  const r = list.map((x) => x.r);
  const rnd = seeded(11);
  const falls: number[] = [], streaks: number[] = [];
  let below = 0;
  for (let k = 0; k < rounds; k++) {
    let total = 0, peak = 0, fall = 0, streak = 0, worst = 0;
    // Drawn with replacement: a plain shuffle would always end at the same total.
    for (let i = 0; i < r.length; i++) {
      const x = r[Math.floor(rnd() * r.length)];
      total += x;
      peak = Math.max(peak, total);
      fall = Math.max(fall, peak - total);
      streak = x <= 0 ? streak + 1 : 0;
      worst = Math.max(worst, streak);
    }
    falls.push(fall);
    streaks.push(worst);
    if (total < 0) below++;
  }
  const at = (v: number[], q: number) => v.sort((a, b) => a - b)[Math.floor(q * (v.length - 1))];
  return { rounds, medianDrawdown: at(falls, 0.5), drawdown95: at(falls, 0.95), losingStreak95: at(streaks, 0.95), endsBelowZero: below / rounds };
}

export type Reliability = { bucket: string; trades: number; predicted: number; actual: number };
export type Calibration = { calibrated: boolean; trades: number; needed: number; brier: number | null; baseBrier: number | null; error: number | null; buckets: Reliability[]; note: string };
export const CALIBRATION_TRADES = 100;
const BUCKET = 5;

/**
 * Can the score be read as a chance of winning? Each trade is predicted only from trades that ended before it
 * began, by the win rate of its score bucket pulled towards the overall rate. The Brier score is compared with
 * saying the overall rate every time: a score that is not better than that carries no probability.
 */
export function calibrate(list: Array<Pick<T, "at" | "exit" | "r"> & { score: number }>): Calibration {
  const t = [...list].sort((a, b) => a.at - b.at);
  const ended = [...list].sort((a, b) => a.exit - b.exit);
  const key = (s: number) => Math.min(95, Math.floor(s / BUCKET) * BUCKET);
  const seen = new Map<number, [number, number]>();
  let wins = 0, n = 0, e = 0;
  const said: Array<{ p: number; base: number; won: number; key: number }> = [];
  for (const x of t) {
    for (; e < ended.length && ended[e].exit <= x.at; e++) {
      const won = ended[e].r > 0 ? 1 : 0;
      const b = seen.get(key(ended[e].score)) ?? [0, 0];
      seen.set(key(ended[e].score), [b[0] + won, b[1] + 1]);
      wins += won;
      n++;
    }
    if (n < 30) continue;
    const base = wins / n;
    const [w, c] = seen.get(key(x.score)) ?? [0, 0];
    said.push({ p: (w + 20 * base) / (c + 20), base, won: x.r > 0 ? 1 : 0, key: key(x.score) });
  }
  const buckets = [...new Set(said.map((s) => s.key))].sort((a, b) => a - b).map((k) => {
    const mine = said.filter((s) => s.key === k);
    return { bucket: `${k}–${k === 95 ? 100 : k + BUCKET - 1}`, trades: mine.length, predicted: mean(mine.map((s) => s.p)), actual: mean(mine.map((s) => s.won)) };
  });
  const enough = said.length >= CALIBRATION_TRADES;
  const brier = said.length ? mean(said.map((s) => (s.p - s.won) ** 2)) : null;
  const baseBrier = said.length ? mean(said.map((s) => (s.base - s.won) ** 2)) : null;
  const error = said.length ? buckets.reduce((a, b) => a + (b.trades / said.length) * Math.abs(b.predicted - b.actual), 0) : null;
  const better = brier !== null && baseBrier !== null && brier < baseBrier;
  const calibrated = enough && better && (error as number) <= 0.05;
  return {
    calibrated, trades: said.length, needed: Math.max(0, CALIBRATION_TRADES - said.length), brier: enough ? brier : null, baseBrier: enough ? baseBrier : null, error: enough ? error : null, buckets: enough ? buckets : [],
    note: calibrated ? "The score separates winners from losers on trades it had not seen."
      : !enough ? `Probability not calibrated: ${said.length} of ${CALIBRATION_TRADES} trades that can be judged.`
      : !better ? "Probability not calibrated: the score predicts no better than the overall win rate." : "Probability not calibrated: predictions and results are more than 5 points apart.",
  };
}
