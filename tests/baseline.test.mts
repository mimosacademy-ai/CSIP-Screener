/**
 * The baselines of study 12. Every price here is made up, because only then is the right answer known.
 * Run: npm run test:baseline
 */
process.env.DATABASE_URL ??= "postgres://none:none@127.0.0.1:1/none";
import type { CandleLike } from "../src/lib/indicators/core";
import type { TradePlan } from "../src/lib/engine/trade";
import type { Row } from "../src/lib/lab/baseline";
const B = await import("../src/lib/lab/baseline");

let failed = 0, passed = 0;
function check(label: string, ok: boolean, detail: unknown = "") {
  if (ok) passed++; else failed++;
  console.log(`${ok ? "  ok  " : " FAIL "} ${label}${detail === "" ? "" : ` (${JSON.stringify(detail)})`}`);
}
const H = 3_600_000, ATR = 1;
/** A walk in small steps, so that a candle has a true high and low. */
function walk(n: number, drift: number, seed: string): CandleLike[] {
  const rnd = B.dice(seed), out: CandleLike[] = [];
  let p = 100;
  for (let i = 0; i < n; i++) {
    const open = p; let high = p, low = p;
    for (let k = 0; k < 60; k++) { p *= Math.exp((rnd() < 0.5 ? -1 : 1) * 0.0008 + drift / 60); high = Math.max(high, p); low = Math.min(low, p); }
    out.push({ openTimeMs: i * H, closeTimeMs: (i + 1) * H - 1, open, high, low, close: p, volume: 1 });
  }
  return out;
}
const atrOf = (c: CandleLike[]) => c.map((x) => x.close * 0.01 * ATR);
function planAt(c: CandleLike[], i: number, long: boolean): TradePlan {
  const sign = long ? 1 : -1, e = c[i].close, d = e * 0.02, at = c[i].closeTimeMs + 1;
  return { direction: long ? "LONG" : "SHORT", entry: e, zoneLow: e * 0.99, zoneHigh: e * 1.01, stop: e - sign * d, tp: [e + sign * d, e + 2 * sign * d, e + 3 * sign * d], confirmedMs: at, entryExpiresMs: at + 4 * H, maxHoldMs: 96 * H, trail: 0.03 * e };
}
const draws = (c: CandleLike[], long: boolean, cost: number) => B.onTrendless(planAt(c, 900, long), c[900].close, B.trendless(c, atrOf(c), 900), "1h", cost, B.dice("x"), 20_000);

console.log("1. Prices without a trend");
const flat = walk(3000, 0, "flat"), up = walk(3000, 0.001, "up");
// One history of 500 candles has chance patterns of its own, which differ from signal to signal, so many are averaged.
for (const [name, drift] of [["flat", 0], ["rising", 0.001], ["falling", -0.001]] as const) {
  const mean = { long: 0, short: 0 }, MANY = 300;
  for (let k = 0; k < MANY; k++) {
    const c = walk(600, drift, `${name}${k}`), m = B.trendless(c, atrOf(c), 590);
    for (const side of ["long", "short"] as const) mean[side] += (B.onTrendless(planAt(c, 590, side === "long"), c[590].close, m, "1h", 0, B.dice(`${k}`), 100)?.r ?? NaN) / MANY;
  }
  // The standard error of this average is 0.007R, measured over 1,000 histories.
  check(`${name}: long and short earn about nothing before costs`, [mean.long, mean.short].every((r) => Math.abs(r) < 0.03), [+mean.long.toFixed(3), +mean.short.toFixed(3)]);
}
const free = draws(flat, true, 0)?.r ?? NaN, paid = draws(flat, true, 0.19)?.r ?? NaN;
check("costs of 0.19% on a 2% stop take 0.095R", Math.abs(free - paid - 0.095) < 0.002, +(free - paid).toFixed(4));
const moves = B.trendless(up, atrOf(up), 900);
check("the moves average to no change", Math.abs(moves.reduce((a, m) => a + Math.exp(m[3]), 0) / moves.length - 1) < 1e-9);
check("a move keeps its high and low outside its open and close", moves.every((m) => m[1] >= Math.max(m[0], m[3]) - 1e-12 && m[2] <= Math.min(m[0], m[3]) + 1e-12));
const later = up.map((c, i) => (i > 900 ? { ...c, open: c.open * 9, high: c.high * 9, low: c.low * 9, close: c.close * 9 } : c));
check("nothing after the signal is read", JSON.stringify(B.trendless(later, atrOf(later), 900)) === JSON.stringify(moves));
check("too little history gives no baseline", B.onTrendless(planAt(up, 50, true), up[50].close, B.trendless(up, atrOf(up), 50), "1h", 0, B.dice("x")) === null);
check("the same key gives the same draws", JSON.stringify(draws(flat, true, 0)) === JSON.stringify(draws(flat, true, 0)));
const double = atrOf(up).map((a, i) => (i === 900 ? a * 2 : a));
const wide = (m: number[][]) => Math.sqrt(m.reduce((a, x) => a + x[3] ** 2, 0) / m.length);
check("moves grow with the ATR of the signal", Math.abs(wide(B.trendless(up, double, 900)) / wide(moves) - 2) < 0.1);

console.log("2. Other times");
const all = B.places(up, atrOf(up), [0.1, 5], () => true, 102, 2500 * H);
check("no place whose trade could run past the end", Math.max(...all) + 102 < 2500 && Math.max(...all) + 103 >= 2500, Math.max(...all));
const none = new Array(3000).fill(false);
const rising = (long: boolean) => B.atOtherTimes(planAt(up, 900, long), 900, up, atrOf(up), none, all, 0, B.dice("y"), 5000)?.r ?? NaN;
check("a rising market pays random longs and charges random shorts", rising(true) > 0.1 && rising(false) < -0.1, [+rising(true).toFixed(3), +rising(false).toFixed(3)]);
const halted = atrOf(up).map((a, i) => (i >= 300 && i < 400 ? a * 1e-9 : a)), open = B.places(up, halted, [0.1, 5], () => true, 102, 2500 * H);
check("a halted pair is no place to trade", !open.some((i) => i >= 300 && i < 400) && open.length === all.length - 100);
const calm = atrOf(up).map((a, i) => (i === 900 ? a * 2 : a)), at = (cost: number) => B.atOtherTimes(planAt(up, 900, true), 900, up, calm, none, all, cost, B.dice("z"), 1000)?.r ?? NaN;
check("at half the ATR the costs in R stay those of the signal", Math.abs(at(0) - at(0.19) - 0.095) < 0.002, +(at(0) - at(0.19)).toFixed(4));
const p = planAt(up, 900, true), moved = B.movedTo({ ...p, entry: p.entry + 1 }, up[900], up[1200], 2);
check("a moved plan keeps its distances in ATR", !!moved && Math.abs(moved.entry - up[1200].close - 2) < 1e-9 && Math.abs(moved.tp[0] - up[1200].close - 2 * (p.tp[0] - p.entry)) < 1e-9 && moved.confirmedMs === up[1200].closeTimeMs + 1);

console.log("3. The comparison");
const rnd = B.dice("rows"), WEEK = 7 * 24 * H;
const rows = (edge: number): Row[] => Array.from({ length: 4000 }, (_, i) => {
  const base = { n: 100, r: -0.1, wins: 0.4, tp1: 0.45 };
  return { symbol: "A", long: true, at: Math.floor(i / 20) * WEEK + H, exit: 0, r: -0.1 + edge + (rnd() - 0.5) * 2, tp1: true, cost: 0.1, funding: null, strategy: "X", regime: "BULL", trendless: base, otherTimes: null };
});
const some = B.against(rows(0.1), "trendless", 100 * WEEK);
check("an edge of 0.10R is found", !!some && Math.abs(some.edge - 0.1) < 0.03 && (some.ahead ?? 0) > 0.9875 && some.halves.every((h) => h > 0), some?.edge);
const called = Array.from({ length: 100 }, () => B.against(rows(0), "trendless", 100 * WEEK)).filter((x) => (x?.ahead ?? 1) >= 0.9875).length;
// 1.25 of 100 are expected at this level; more than 5 would happen about once in two hundred times.
check("without an edge one is rarely called", called <= 5, `${called} of 100`);
check("gross is net with the costs put back", !!some && Math.abs(some.gross - some.net - 0.1) < 1e-9);
check("a baseline that is missing is not counted as zero", B.against(rows(0), "otherTimes", 0) === null);

console.log("4. Funding and order flow as filters");
const F = await import("../src/lib/lab/filters");
const DAY = 24 * H, Q = H / 4, T0 = 30 * DAY;
const flowRows = Array.from({ length: 40 * 96 }, (_, i) => ({ openTimeMs: i * Q, turnover: 100, takerBuy: i * Q >= T0 ? 100 : i * Q >= T0 - DAY ? 75 : 50 }));
const flow = F.flowOf(flowRows, Q);
check("taker share of the last day, and nothing after the signal", flow(T0, DAY) === 0.5 && Math.abs((flow(T0, 7 * DAY) ?? 9) - 0.5 / 7) < 1e-9);
const lastSold = F.flowOf(flowRows.map((c) => (c.openTimeMs === T0 - Q ? { ...c, takerBuy: 0 } : c)), Q);
check("a candle counts once it has ended, not before", lastSold(T0 - 1, DAY) === 0.5 && (lastSold(T0, DAY) ?? 9) < 0.5);
check("a window with holes gives no reading", F.flowOf(flowRows.filter((c) => c.openTimeMs < T0 - DAY || c.openTimeMs > T0 - DAY / 2), Q)(T0, DAY) === null);
const fees = Array.from({ length: 100 }, (_, i) => ({ atMs: i * 8 * H, rate: 0.0001 })), funding = F.fundingOf(fees);
check("funding of a day is its three payments", Math.abs((funding(T0, DAY) ?? 9) - 0.03) < 1e-9, funding(T0, DAY));
check("a payment after the signal is not read", Math.abs((F.fundingOf(fees.map((f) => (f.atMs > T0 ? { ...f, rate: 9 } : f)))(T0, DAY) ?? 9) - 0.03) < 1e-9);
check("no reading without the whole window or when the record stopped", funding(3 * DAY, 7 * DAY) === null && funding(40 * DAY, DAY) === null);
const L = F.readingsAt(T0, true, flow, funding), Sh = F.readingsAt(T0, false, flow, funding);
check("a short reads the opposite of a long", F.READINGS.every((k) => L[k] === -(Sh[k] as number)) && (L.FUND_1D ?? 0) > 0);
function market(edge: (late: boolean) => number, seed: string): import("../src/lib/lab/filters").SignalRow[] {
  const r = B.dice(seed), base = { n: 30, r: -0.05, wins: 0.5, tp1: 0.5 };
  return Array.from({ length: 12_000 }, (_, i) => {
    const t = Math.floor(i / 60) * WEEK + H, v = r() * 2 - 1, result = -0.05 + (v > 1 / 3 ? edge(i >= 6000) : 0) + (r() - 0.5) * 3;
    return { symbol: "A", long: true, at: t, exit: t + H, r: result, real: result, tp1: true, cost: 0.05, funding: 0, strategy: "X", regime: "BULL", trendless: base, otherTimes: base, readings: { FUND_1D: r(), FUND_7D: r(), FLOW_1D: v, FLOW_7D: r(), FLOW_SHIFT: r() } };
  });
}
const found = (l: ReturnType<typeof market>) => F.decide(F.judgeFilters(l, 100 * WEEK)), name = (t: { reading: string; keep: string }) => `${t.reading} ${t.keep}`;
const good = found(market(() => 0.25, "good")), passedOnes = good.filter((t) => t.check?.informs);
check("a filter that works is found, and only that one", passedOnes.length === 1 && name(passedOnes[0]) === "FLOW_1D HIGH" && !!passedOnes[0].check?.pays, passedOnes.map(name));
const gone = found(market((late) => (late ? 0 : 0.25), "gone")).find((t) => name(t) === "FLOW_1D HIGH");
check("one that worked only in the design period is looked at and refused", !!gone?.check && !gone.check.informs);
const luck = Array.from({ length: 12 }, (_, k) => found(market(() => 0, `luck${k}`)));
// Measured on 200 made-up studies: 4 passed by luck. Three of twelve would happen about once in six hundred times.
const lucky = luck.filter((l) => l.some((t) => t.check?.informs)).length;
check("filters without information rarely pass", lucky <= 2, `${lucky} of 12 studies, ${luck.flat().filter((t) => t.check).length} of ${luck.flat().length} filters looked at`);
check("the later period stays closed without a reason", luck.flat().every((t) => (t.check !== null) === ((t.design.ahead ?? 0) >= 0.95)));

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
