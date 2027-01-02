/**
 * Study 12: the running rules against the same trades without a signal (src/lib/lab/baseline.ts).
 *
 *   npx tsx scripts/baseline.mts [--tf 1h,4h] [--from 2023-01] [--to 2026-06-25] [--pairs 50] [--draws 100] [--out file.json]
 *
 * Study 13, the same signals filtered by funding and order flow (src/lib/lab/filters.ts):
 *
 *   npx tsx scripts/baseline.mts --filters [--split 2025-01-02] [--draws 30] [--out file.json]
 *
 * It reads the public archive only and writes one file. No database, no setting and no signal is touched.
 */
import { type ChildProcess, fork } from "node:child_process";
import { writeFileSync } from "node:fs";
import { cpus } from "node:os";
import { fileURLToPath } from "node:url";
import type { SignalRow, Trial } from "../src/lib/lab/filters";
import type { Unit } from "../src/lib/lab/history";
import type { SignalTimeframe } from "../src/lib/config";

process.env.DATABASE_URL ??= "postgres://none:none@127.0.0.1:1/none";
const { TF_MS } = await import("../src/lib/config");
const { roundTripCostPct } = await import("../src/lib/engine/trade");
const { archiveFunding, archiveRows, inParallel, monthlyUniverse, monthOf, monthsBetween, monthStart } = await import("../src/lib/lab/archive");
const B = await import("../src/lib/lab/baseline");
const F = await import("../src/lib/lab/filters");
const { parseFlow } = await import("../src/lib/lab/flow");
const { runJob } = await import("../src/lib/lab/evaluate");
const { loadPair, unitsOf } = await import("../src/lib/lab/history");
const { baseSettings } = await import("../src/lib/lab/space");
const { weekFloor } = await import("../src/lib/lab/tally");

type Ask = { unit: Unit; tf: SignalTimeframe; fromMs: number; toMs: number; draws: number; filters: boolean };

async function work({ unit, tf, fromMs, toMs, draws, filters }: Ask): Promise<SignalRow[]> {
  const pair = await loadPair(unit);
  if (!pair) return [];
  const s = baseSettings(tf), cost = roundTripCostPct(s), rows: Array<SignalRow & { filled: number }> = [], held = new Map<unknown, number[]>();
  // The limits of `assess` in opportunity.ts, carried over to this timeframe in the same way.
  const wide = Math.sqrt(TF_MS[tf] / TF_MS[s.preferredTimeframe]), limits: [number, number] = [s.minAtrPctOfPrice * wide, s.maxAtrPctOfPrice * wide];
  runJob(pair, { tf, patches: [{}], fromMs, toMs, borders: [toMs], detail: false }, (o, { candles, series, inside }) => {
    const { state: st, plan, index } = o;
    if (st.fill === null || st.r === null || st.filledMs === null) return;
    const where = held.get(candles) ?? B.places(candles, series.atr, limits, inside, B.roomFor(plan, tf), toMs);
    held.set(candles, where);
    const key = `${pair.symbol}|${tf}|${o.direction}|${plan.confirmedMs}`;
    rows.push({
      symbol: pair.symbol, long: o.direction === "LONG", at: plan.confirmedMs, exit: st.closedMs as number, filled: st.filledMs, r: st.r, tp1: st.tpHit > 0, cost: (st.fill * cost) / 100 / Math.abs(st.fill - plan.stop), funding: null, real: null, readings: { FUND_1D: null, FUND_7D: null, FLOW_1D: null, FLOW_7D: null, FLOW_SHIFT: null }, strategy: o.strategies[0], regime: o.regime,
      trendless: B.onTrendless(plan, candles[index].close, B.trendless(candles, series.atr, index, limits[0]), tf, cost, B.dice(`${key}|a`), draws),
      otherTimes: B.atOtherTimes(plan, index, candles, series.atr, o.direction === "LONG" ? series.smc.bearCHoCH : series.smc.bullCHoCH, where, cost, B.dice(`${key}|b`), draws),
    });
  });
  const months = new Map<string, Awaited<ReturnType<typeof archiveFunding>>>();
  for (const x of rows) {
    const need = monthsBetween(x.filled, x.exit + 1);
    for (const m of need) if (!months.has(m)) months.set(m, await archiveFunding(unit.cache, pair.symbol, m));
    if (need.some((m) => !months.get(m)?.length)) continue;
    // The whole position is charged to the end, though part of it is closed at the first target: a little too much.
    const paid = need.flatMap((m) => months.get(m) ?? []).filter((f) => f.atMs > x.filled && f.atMs <= x.exit).reduce((a, f) => a + f.rate, 0);
    x.funding = ((x.long ? 1 : -1) * paid * 100 * x.cost) / cost;
    // The costs of a trade hold a reserve for funding; what was really paid takes its place.
    x.real = x.r + (s.fundingReservePct / cost) * x.cost - x.funding;
  }
  if (filters && rows.length) {
    const WEEK = 7 * 86_400_000, times = rows.map((x) => x.at), a = Math.min(...times) - WEEK - 86_400_000, b = Math.max(...times);
    const flow = F.flowOf((await archiveRows(unit.cache, pair.symbol, "15m", a, b, parseFlow)).sort((x, y) => x.openTimeMs - y.openTimeMs), TF_MS["15m"]);
    const paid: Array<{ atMs: number; rate: number }> = [];
    // A month without a file is a hole, and no window may be read across it.
    for (const m of monthsBetween(a, b + 1)) { const f = months.get(m) ?? (await archiveFunding(unit.cache, pair.symbol, m)); if (f?.length) paid.push(...f); else paid.length = 0; }
    const funding = F.fundingOf(paid.sort((x, y) => x.atMs - y.atMs));
    for (const x of rows) x.readings = F.readingsAt(x.at, x.long, flow, funding);
  }
  return rows;
}

if (process.argv[2] === "worker") {
  process.on("message", (m: Ask) => { work(m).then((rows) => process.send?.({ rows }), (e: Error) => process.send?.({ error: e.stack })); });
} else {
  const arg = (name: string, fallback: string) => { const i = process.argv.indexOf(`--${name}`); return i < 0 ? fallback : process.argv[i + 1]; };
  const say = (t: string) => console.log(`${new Date().toISOString().slice(11, 19)} ${t}`);
  const cache = arg("cache", ".lab-cache"), fromMs = monthStart(arg("from", "2023-01")), toMs = weekFloor(Date.parse(`${arg("to", "2026-06-25")}T00:00:00Z`));
  const universe = await monthlyUniverse(cache, monthsBetween(fromMs, toMs), Number(arg("pairs", "50")));
  // Candles after the end serve only to see that a trade was still open there; such a trade is left out.
  const units = unitsOf(cache, universe, toMs + 35 * 86_400_000);
  say(`${units.length} pieces of ${new Set(units.map((u) => u.symbol)).size} pairs, ${new Date(fromMs).toISOString().slice(0, 10)} to ${new Date(toMs).toISOString().slice(0, 10)}`);
  await inParallel(units, 12, loadPair);
  await inParallel([...new Set(units.flatMap((u) => u.months.flatMap((m) => [m, monthOf(monthStart(m) + 50 * 86_400_000)]).map((m) => `${u.symbol} ${m}`)))], 24, (k) => archiveFunding(cache, k.split(" ")[0], k.split(" ")[1]));
  say("The history is on disk");
  const children: ChildProcess[] = Array.from({ length: Number(process.env.LAB_WORKERS) || cpus().length }, () => fork(fileURLToPath(import.meta.url), ["worker"], { execArgv: process.execArgv }));
  const report: Record<string, unknown> = {}, filters = process.argv.includes("--filters"), trials: Array<Trial & { tf: string }> = [];
  for (const tf of arg("tf", "1h,4h").split(",") as SignalTimeframe[]) {
    const rows: SignalRow[] = [], middle = weekFloor((fromMs + toMs) / 2);
    let next = 0;
    await Promise.all(children.map((child) => new Promise<void>((done, fail) => {
      const give = () => {
        if (next >= units.length) { child.removeAllListeners(); return done(); }
        child.send({ unit: units[next++], tf, fromMs, toMs, draws: Number(arg("draws", filters ? "30" : "100")), filters } satisfies Ask);
      };
      child.on("message", (m: { rows?: SignalRow[]; error?: string }) => { if (m.error) return fail(new Error(m.error)); for (const x of m.rows ?? []) rows.push(x); give(); });
      child.on("exit", () => fail(new Error("a worker stopped")));
      give();
    })));
    // Whole weeks only, as every other study of the lab counts them (`cut` in tally.ts).
    const whole = rows.filter((x) => weekFloor(x.at) >= fromMs);
    rows.splice(0, rows.length, ...whole);
    rows.sort((a, b) => a.at - b.at || a.symbol.localeCompare(b.symbol) || +a.long - +b.long);
    say(`${tf}: ${rows.length} trades`);
    if (filters) { trials.push(...F.judgeFilters(rows, weekFloor(Date.parse(`${arg("split", "2025-01-02")}T00:00:00Z`))).map((t) => ({ ...t, tf }))); continue; }
    const both = (l: SignalRow[]) => ({ trades: l.length, net: l.reduce((a, x) => a + x.r, 0) / l.length, trendless: B.against(l, "trendless", middle), otherTimes: B.against(l, "otherTimes", middle) });
    const by = (f: (x: SignalRow) => string) => Object.fromEntries([...new Set(rows.map(f))].sort().map((k) => [k, both(rows.filter((x) => f(x) === k))]));
    const known = rows.filter((x) => x.funding !== null), mean = (f: (x: SignalRow) => number) => known.reduce((a, x) => a + f(x), 0) / known.length;
    report[tf] = { all: both(rows), funding: { trades: known.length, paidR: mean((x) => x.funding as number), net: mean((x) => x.r), costR: mean((x) => x.cost) }, strategy: by((x) => x.strategy), side: by((x) => (x.long ? "LONG" : "SHORT")), regime: by((x) => x.regime) };
  }
  for (const c of children) c.kill();
  writeFileSync(arg("out", "baseline.json"), `${JSON.stringify(filters ? F.decide(trials) : report, null, 1)}\n`);
  process.exit(0);
}
