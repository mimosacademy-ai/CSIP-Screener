/**
 * The research lab: what a configuration may change, how a study chooses and judges, and what the server lets happen.
 * The markets of the study tests are made up, because only then is it known what the right answer is.
 * The second half needs a database whose name ends in "_test"; without one it is left out and says so.
 * Run: DATABASE_URL=postgresql://.../confluence_test npm run test:lab
 */
import "./env.mts";
import { readFileSync } from "node:fs";
import { crc32, deflateRawSync } from "node:zlib";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { CandleLike } from "../src/lib/indicators/core";
import type { Observation } from "../src/lib/lab/evaluate";
import type { Tally } from "../src/lib/lab/tally";

const { DEFAULT_SETTINGS, LAB_ONLY, PRESETS, SIGNAL_TIMEFRAMES, TF_MS } = await import("../src/lib/config");
const { applyPresetToSettings } = await import("../src/lib/engine/presets");
const { findOpportunities } = await import("../src/lib/engine/opportunity");
const { parseKlines, unbroken, unzipOne } = await import("../src/lib/lab/archive");
const S = await import("../src/lib/lab/space");
const { runJob } = await import("../src/lib/lab/evaluate");
const { diagnose, hypotheses } = await import("../src/lib/lab/diagnose");
const { choose, foldsOf, study } = await import("../src/lib/lab/study");
const T = await import("../src/lib/lab/tally");
const { emptyState, LAB_RULES, stateSchema } = await import("../src/lib/lab/report");
const { record } = await import("../src/lib/lab/cli");
const R = await import("../src/lib/lab/registry");
const { seeded } = await import("../src/lib/learning/patterns");

let passed = 0, failed = 0;
function check(label: string, ok: boolean, detail: unknown = "") {
  if (ok) passed++;
  else failed++;
  console.log(`${ok ? "  ok  " : " FAIL "} ${label}${ok || detail === "" ? "" : ` -> ${JSON.stringify(detail)?.slice(0, 500)}`}`);
}
const fails = async (work: () => unknown) => { try { await work(); return null; } catch (e) { return (e as Error).message; } };
const DAY = 86_400_000;

console.log("1. The archive");
{
  const csv = Buffer.from("open_time,open,high,low,close,volume,close_time,quote_volume\n1000,1,2,0.5,1.5,10,1999,15\n");
  const body = deflateRawSync(csv), name = Buffer.from("a.csv");
  const local = Buffer.alloc(30); local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(8, 8); local.writeUInt16LE(name.length, 26);
  const dir = Buffer.alloc(46); dir.writeUInt32LE(0x02014b50, 0); dir.writeUInt16LE(8, 10); dir.writeUInt32LE(crc32(csv), 16); dir.writeUInt32LE(body.length, 20); dir.writeUInt32LE(csv.length, 24); dir.writeUInt16LE(name.length, 28);
  const end = Buffer.alloc(22); end.writeUInt32LE(0x06054b50, 0); end.writeUInt32LE(30 + name.length + body.length, 16);
  const zip = Buffer.concat([local, name, body, dir, name, end]);
  check("a file is unpacked and its header skipped", parseKlines(unzipOne(zip).toString())[0]?.close === 1.5);
  const bad = Buffer.from(zip); bad.writeUInt32LE(1, 30 + name.length + body.length + 16);
  check("a damaged file is refused", (await fails(() => unzipOne(bad)))?.includes("checksum") === true);
  check("a candle that makes no sense is refused", (await fails(() => parseKlines("1,1,1,2,1,1,2,1\n"))) !== null);
  const c = [0, 1, 2, 5, 6].map((t) => ({ openTimeMs: t }) as CandleLike);
  check("a hole ends a series", unbroken(c, 1).map((x) => x.length).join() === "3,2");
}

console.log("2. Configurations");
{
  for (const tf of SIGNAL_TIMEFRAMES) {
    const id = { "15m": "scalper", "1h": "intraday", "4h": "swing" }[tf] as keyof typeof PRESETS;
    // The lab baseline is research even for M15; production callers use the
    // default H1/H4 context instead.
    const live = applyPresetToSettings(PRESETS[id], DEFAULT_SETTINGS, { research: tf === "15m" }), lab = S.baseSettings(tf);
    check(`${tf}: the lab starts from what the server runs`, JSON.stringify(live.opportunities) === JSON.stringify(lab.opportunities) && live.minAtrPctOfPrice === lab.minAtrPctOfPrice && live.maxAtrPctOfPrice === lab.maxAtrPctOfPrice && live.preferredTimeframe === lab.preferredTimeframe);
    check(`${tf}: every value in use is one of its choices`, S.AXIS_KEYS.every((k) => S.axisOf(k).values.includes(S.axisOf(k).read(lab))), S.AXIS_KEYS.filter((k) => !S.axisOf(k).values.includes(S.axisOf(k).read(lab))));
  }
  const base = S.baseSettings("1h"), before = JSON.stringify(base);
  const s = S.applyPatch(base, { set: { minStop: 6, target: 2, weightHtf: 45, emaFast: 10 }, only: ["TREND"], skip: ["*|RANGING|*"] });
  check("applying one changes a copy", JSON.stringify(base) === before && s.opportunities.minStopAtr === 6 && s.opportunities.tpR.join() === "2,4,6" && s.featurePeriods.emaFast === 10);
  check("the furthest stop makes room for the nearest", s.opportunities.maxStopAtr === 7);
  check("weights still add up to 100", Math.abs(Object.values(s.opportunities.weights).reduce((a, b) => a + b, 0) - 100) < 1e-9);
  check("costs, risk limits and the paper account are out of reach", ["feeRatePct", "slippagePct", "risk", "maxConcurrent"].every((k) => S.readPatch({ set: { [k]: 1 } }).error) && JSON.stringify(s.risk) === JSON.stringify(base.risk) && s.feeRatePct === base.feeRatePct);
  check("values off the list, unknown strategies and odd rules are refused", [{ set: { minStop: 0.1 } }, { only: ["MAGIC"] }, { skip: ["*|*"] }, { skip: ["*|*|*|x"] }, { code: "x" }, [], null, "x"].every((x) => S.readPatch(x).error !== null));
  check("the same configuration has one name", S.patchHash({ set: { minStop: 2.5, rsi: 7 } }) === S.patchHash({ set: { rsi: 7, minStop: 2.5 }, skip: [] }));
  const pool = S.scatter(base, 80, 9);
  check("random points are valid, different and repeatable", pool.length === 80 && pool.every((p) => !S.readPatch(p).error) && JSON.stringify(pool) === JSON.stringify(S.scatter(base, 80, 9)) && new Set(pool.map(S.patchKey)).size === 80);
  check("neighbours are one step away", S.around({ set: { minStop: 2.5 } }, base).map(S.patchKey).join() === "minStop=3", S.around({ set: { minStop: 2.5 } }, base).map(S.patchKey));
}

console.log("3. The finder under a configuration");
type Recorded = { frames: Record<string, { from: number; bars: number[][] }> };
const rec = JSON.parse(readFileSync(new URL("./fixtures/eth-okx.json", import.meta.url), "utf8")) as Recorded;
const frame = (tf: "15m" | "1h" | "4h" | "1d"): CandleLike[] => rec.frames[tf].bars.map(([open, high, low, close, volume, turnover], i) => ({ openTimeMs: rec.frames[tf].from + i * TF_MS[tf], closeTimeMs: rec.frames[tf].from + (i + 1) * TF_MS[tf] - 1, open, high, low, close, volume, turnover }));
{
  const candles = frame("15m"), htf = { "1h": frame("1h"), "4h": frame("4h"), "1d": frame("1d") };
  const base = S.baseSettings("15m");
  base.opportunities = { ...base.opportunities, maxCostShare: 0.3, grades: { A: 75, B: 60, C: 0 } };
  const run = (p: Parameters<typeof S.applyPatch>[1]) => findOpportunities({ tf: "15m", candles, htf, settings: S.applyPatch(base, p) });
  const all = run({});
  check("an empty configuration changes nothing", JSON.stringify(all) === JSON.stringify(findOpportunities({ tf: "15m", candles, htf, settings: base })) && all.list.length > 5, all.list.length);
  check("strategies of the lab start nothing by themselves", all.list.every((o) => !o.strategies.some((x) => LAB_ONLY.includes(x))));
  const regime = all.list[0].regime;
  const without = run({ skip: [`*|${regime}|*`] });
  check("a market that is left out gives no signal, and it is counted", without.list.every((o) => o.regime !== regime) && without.unsuited > 0 && without.watching.every((o) => o.regime !== regime));
  check("only the chosen strategy starts one", run({ only: ["PULLBACK"] }).list.every((o) => o.strategies.join() === "PULLBACK"));
  const far = run({ set: { notBefore: 1 } }).list;
  check("an entry can be made to wait until price is beyond the fast EMA", far.every((o) => (o.direction === "LONG" ? 1 : -1) * (o.readings.stretch as number) >= 0.999), far.map((o) => o.readings.stretch));
  let same = true;
  const p = { set: { emaFast: 10, swing: 3, minStop: 2.5 }, only: ["RETEST", "RANGE_FADE", "TREND", "MACD_SHIFT", "BREAKOUT"] } as Parameters<typeof run>[0];
  const mine = run(p);
  for (const x of mine.list.slice(0, 25)) {
    const at = candles[x.index].closeTimeMs;
    const cut = Object.fromEntries(Object.entries(htf).map(([t, c]) => [t, c.filter((b) => b.closeTimeMs <= at)]));
    const again = findOpportunities({ tf: "15m", candles: candles.slice(0, x.index + 1), htf: cut, settings: S.applyPatch(base, p) }).list.at(-1);
    same &&= again?.index === x.index && again.score === x.score && again.regime === x.regime && JSON.stringify(again.readings) === JSON.stringify(x.readings);
  }
  check("no later candle is used, new strategies and regime included", same && mine.list.length > 5, mine.list.length);
}
{
  // One pair of one year on M15: a trade across a border counts on neither side, and months outside the list do not count.
  const rnd = seeded(3);
  let px = 100;
  const m15 = Array.from({ length: 6000 }, (_, i): CandleLike => { const open = px; px *= 1 + (rnd() - 0.5) * 0.012; return { openTimeMs: i * TF_MS["15m"], closeTimeMs: (i + 1) * TF_MS["15m"] - 1, open, close: px, high: Math.max(open, px) * 1.002, low: Math.min(open, px) * 0.998, volume: 100 + 100 * rnd() }; });
  const span = { fromMs: 20 * DAY, toMs: 55 * DAY };
  const job = { tf: "15m" as const, patches: [{}, { set: { minStop: 3 } }], ...span, detail: true };
  const pair = { symbol: "XUSDT", m15, daily: [], member: [[20 * DAY, 40 * DAY], [50 * DAY, 60 * DAY]] as Array<[number, number]> };
  const free = runJob(pair, { ...job, borders: [] }).unchanged, border = 30 * DAY;
  const held = runJob(pair, { ...job, borders: [border] }).unchanged;
  check("signals count only in the months the pair was on the list", (free.list ?? []).length > 20 && (free.list ?? []).every((o) => (o.at >= 20 * DAY && o.at < 40 * DAY) || (o.at >= 50 * DAY && o.at < 55 * DAY)), free.signals);
  check("a trade across a border is left out", (held.list ?? []).every((o) => !(o.at < border && o.exit >= border)) && held.signals === (free.list ?? []).filter((o) => !(o.at < border && o.exit >= border)).length);
  check("the weekly sums and the list agree", T.count(free.tally) === (free.list ?? []).filter((o) => o.r !== null).length && Math.abs(T.average(free.tally) - (free.list ?? []).filter((o) => o.r !== null).reduce((a, o) => a + (o.r as number), 0) / T.count(free.tally)) < 1e-9);
}

console.log("4. Diagnosis");
const obs = (i: number, rnd: () => number, edge: (o: Observation) => number): Observation => {
  const regime = (["RANGING", "WEAK_BULL", "WEAK_BEAR"] as const)[Math.floor(rnd() * 3)], long = rnd() < 0.5;
  const o: Observation = {
    symbol: `P${i % 20}USDT`, long, at: i * 0.05 * DAY, exit: i * 0.05 * DAY + DAY / 4, r: 0, status: "STOP_LOSS_HIT", tpHit: 0, mfe: 0.2, mae: -1, hold: 10, strategy: ["PULLBACK", "BREAKOUT", "TREND"][Math.floor(rnd() * 3)], regime, grade: "B", score: 55 + Math.floor(rnd() * 45),
    side: regime === "RANGING" ? "NONE" : (regime === "WEAK_BULL") === long ? "WITH" : "AGAINST", risk: 2, stopAtr: 1.5 + rnd() * 2, costShare: 0.05, htf: rnd(), structure: rnd(), momentum: rnd(), timing: rnd(), stretch: rnd() * 3 - 1, atrRank: rnd(),
  };
  const up = rnd() < 0.5 + edge(o);
  return { ...o, r: up ? 0.95 : -1.05, tpHit: up ? 1 : 0, status: up ? "CLOSED_TRAIL" : "STOP_LOSS_HIT", mfe: up ? 1.5 : 0.2 };
};
const market = (n: number, seed: number, edge: (o: Observation) => number) => { const rnd = seeded(seed); return Array.from({ length: n }, (_, i) => obs(i, rnd, edge)); };
{
  const P = await import("../src/lib/lab/past");
  const parts = [100, 160, 220, 280, 340].map((d) => ({ train: { fromMs: 0, toMs: d * DAY }, test: { fromMs: d * DAY, toMs: (d + 60) * DAY } }));
  const lasting = P.pastWorth(market(8000, 9, (o) => (o.strategy === "TREND" ? 0.12 : -0.05)), parts), coin = P.pastWorth(market(8000, 9, () => 0), parts);
  check("a past that keeps repeating is worth points, a coin's is not", lasting.helps && lasting.spreads.length === 5 && !coin.helps, [lasting, coin]);
  // Good and bad change places every sixty days: the past must not count, however good it was.
  const turning = P.pastWorth(market(8000, 9, (o) => ((o.strategy === "TREND") === (Math.floor((o.at / DAY - 100) / 60) % 2 === 0) ? 0.12 : -0.12)), parts);
  check("a past that turns around is worth nothing", !turning.helps, turning);
  const later = market(8000, 9, (o) => (o.strategy === "TREND" ? 0.12 : -0.05));
  check("nothing after a period is used for it", P.pastWorth(later.map((o) => (o.at >= 160 * DAY ? { ...o, r: 5 } : o)), parts.slice(0, 1)).spreads[0] === P.pastWorth(later, parts.slice(0, 1)).spreads[0]);
  const book = (helps: boolean) => ({ "15m": { base: -0.08, trades: 9000, helps, verdict: "REJECTED", by: new Map([["TREND|RANGING|NONE", { trades: 3000, average: 0.2 }], ["PULLBACK|RANGING|NONE", { trades: 3, average: 0.5 }]]), regimes: new Map([["RANGING", -0.05]]) } });
  const at = (strategy: "TREND" | "PULLBACK" | "BREAKOUT", helps = true) => P.pastOf(book(helps), "15m", { strategy, regime: "RANGING", side: "NONE" });
  check("points stay inside their limit, a few lucky trades earn next to nothing, and an unknown pairing none", at("TREND")?.points === P.MAX_PAST_POINTS && (at("PULLBACK")?.points as number) < 1.5 && at("BREAKOUT")?.points === 0, [at("TREND"), at("PULLBACK"), at("BREAKOUT")]);
  check("no points where the past did not help, and nothing without a study", at("TREND", false)?.points === 0 && at("TREND", false)?.trades === 3000 && P.pastOf({}, "15m", { strategy: "TREND", regime: "RANGING", side: "NONE" }) === null);
  const { rankScore } = await import("../src/lib/engine/ranking");
  const row = { score: 90, status: "READY" as const, used: 0, lean: 0 };
  check("strong indicators with a poor past do not rank above good ones with a better past", rankScore({ ...row, past: { points: -8 } }) < rankScore({ ...row, score: 85, past: { points: 4 } }) && rankScore({ ...row, past: null }) === 90);
  // As many as four years of M15 give.
  const big = market(300_000, 3, (o) => (o.side === "AGAINST" ? -0.1 : 0.02)).map((o) => ({ ...o, at: o.at / 20, exit: o.exit / 20 }));
  const { cellsOf, judge } = await import("../src/lib/lab/study");
  const { calibrate } = await import("../src/lib/research/stats");
  const said = await fails(() => { const d = diagnose(big, 0.1); hypotheses(d, big as never); P.pastWorth(big, parts); cellsOf(big); calibrate(big as never); judge({ mine: big, running: big, neighbours: [], walkForward: { learned: T.summary({}, 0.1), running: T.summary({}, 0.1), ahead: null }, costPct: 0.1, priorLooks: 0 }); });
  check("a history of 300,000 signals can be read", said === null, said);
  check("the deepest fall is counted week by week", T.summary({ 1: [1, 5, 1, 1, 5, 0], 2: [1, -3, 0, 1, 0, 3], 3: [1, -4, 0, 1, 0, 4], 4: [1, 9, 1, 1, 9, 0] } as Tally, 0.1).fall === 7);
}
{
  const d = diagnose(market(8000, 5, (o) => (o.side === "AGAINST" ? -0.12 : 0.03)), 0.1);
  const top = d.findings.find((f) => f.cause === "COUNTER_TREND");
  check("the group that loses is found and gets a rule to test", top !== undefined && top.average < top.rest && top.patch?.skip?.join() === "*|*|AGAINST", d.findings.map((f) => f.cause));
  const one = diagnose(market(8000, 6, (o) => (o.long ? -0.1 : 0.1)), 0.1);
  check("a side that lost is reported but never becomes a rule", one.findings.some((f) => f.cause === "ONE_SIDE" && f.patch === null) && hypotheses(one, []).every((h) => !JSON.stringify(h.patch).includes("LONG")));
  check("a handful of trades explains nothing", diagnose(market(40, 7, () => -0.3), 0.1).findings.length === 0);
  const coin = diagnose(market(8000, 8, () => 0), 0.1);
  check("with a coin it says that costs lose and that direction is not known", ["COSTS", "WRONG_DIRECTION"].every((c) => coin.findings.some((f) => f.cause === c)), coin.findings.map((f) => f.cause));
}

console.log("5. A study");
type Truth = (at: number, p: { stop: number; rnd: () => number }) => number;
/** A market in which only the nearest stop matters, and `truth` says how. It also writes down which data was asked for. */
function fake(truth: Truth, luck = 0) {
  const asked: Array<{ n: number; fromMs: number; toMs: number }> = [];
  const evaluate = async (patches: Parameters<typeof S.applyPatch>[1][], span: { fromMs: number; toMs: number }, _b: number[], detail: boolean) => {
    asked.push({ n: patches.length, ...span });
    return Object.fromEntries(patches.map((p) => {
      const key = S.patchKey(p), rnd = seeded(1 + luck * 100_003 + (parseInt(S.patchHash(p), 16) % 100_000)), tally: Tally = {}, list: Observation[] = [];
      for (let i = 0; i < 20; i++) rnd();
      for (let i = Math.ceil(span.fromMs / (0.05 * DAY)); i * 0.05 * DAY < span.toMs; i++) {
        const o = obs(i, rnd, () => truth(i * 0.05 * DAY, { stop: p.set?.minStop ?? 1.5, rnd }));
        if (rnd() < 0.3) continue;
        T.addTrade(tally, o.at, o.r as number, o.risk);
        if (detail) list.push(o);
      }
      return [key, { tally, signals: T.count(tally), ...(detail ? { list } : {}) }];
    }));
  };
  return { evaluate, asked };
}
const plan = { startMs: 0, sealMs: 1300 * DAY, endMs: 1480 * DAY, firstTrainMs: 365 * DAY, foldMs: 182 * DAY, random: 60, refine: 8, seed: 11, costPct: 0.1, base: S.baseSettings("15m") };
{
  const f = foldsOf(plan);
  check("folds follow each other and none reaches the sealed period", f.length === 5 && f.every((x, i) => x.train.toMs === x.test.fromMs && (i === 0 || x.test.fromMs === f[i - 1].test.toMs)) && (f.at(-1)?.test.toMs ?? Infinity) <= plan.sealMs, f.length);

  const real = fake((_, p) => (p.stop >= 2.5 ? 0.12 : -0.02));
  const good = await study(plan, real.evaluate);
  check("a real improvement is found, judged once and accepted", good.verdict === "VALIDATED" && (good.candidate?.patch.set?.minStop ?? 0) >= 2.5, [good.verdict, good.candidate?.key, good.checks.filter((c) => !c.pass)]);
  const opened = real.asked.filter((a) => a.toMs > T.weekFloor(plan.sealMs));
  check("the sealed period is read once, at the very end, for one candidate and its neighbours", opened.length === 1 && real.asked.indexOf(opened[0]) === real.asked.length - 1 && opened[0].n <= 12, opened);
  check("what was chosen in a fold did well after it", (good.walkForward.learned.expectancy ?? -1) > (good.walkForward.running.expectancy ?? 0));

  const noise = await study(plan, fake(() => 0).evaluate);
  check("in a market without an edge nothing is accepted", noise.verdict !== "VALIDATED" && noise.verdict !== "LOSES_LESS", [noise.verdict, noise.candidate?.key]);

  // One market could be luck. The bar lets about one in twenty through as "loses less"; those still have to prove themselves on new candles.
  const over = [];
  for (let luck = 1; luck <= 8; luck++) over.push(await study(plan, fake((at, p) => (p.stop >= 2.5 && at < T.weekFloor(plan.sealMs) ? 0.12 : -0.02), luck).evaluate));
  const gone = over.find((g) => g.verdict === "REJECTED") as typeof good;
  check("an edge that ended before the sealed period is refused there", over.filter((g) => g.verdict === "REJECTED").length >= 6 && over.every((g) => g.verdict !== "VALIDATED") && gone.checks.some((c) => c.name.startsWith("Better than the running") && !c.pass), over.map((g) => g.verdict));

  const less = await study(plan, fake((_, p) => (p.stop >= 2.5 ? -0.02 : -0.15)).evaluate);
  check("losing less is not called profitable", less.verdict === "LOSES_LESS" && less.checks.some((c) => c.name === "Above zero after costs" && !c.pass), [less.verdict, less.checks.filter((c) => !c.pass)]);
  const strict = await study(plan, fake((_, p) => (p.stop >= 2.5 ? 0.12 : -0.02)).evaluate, undefined, 4);
  check("each earlier look at the same months asks for more proof", strict.checks.find((c) => c.name === "Above zero after costs")?.detail.includes("99.0% needed after 4") === true);

  const c = (key: string, born: number) => ({ key, patch: {}, origin: "RANDOM" as const, reason: "", born });
  const weeks = (r: number): Tally => Object.fromEntries(Array.from({ length: 30 }, (_, w) => [w, [20, 20 * (r + (w % 3) * 0.01), 10, 10, 10, 10]]));
  const span = { fromMs: 0, toMs: 30 * T.WEEK };
  check("an idea from a later fold cannot be used in an earlier one", choose([c("a", 2)], { unchanged: { tally: weeks(0), signals: 1 }, a: { tally: weeks(0.5), signals: 1 } }, span, 1).best === null && choose([c("a", 2)], { unchanged: { tally: weeks(0), signals: 1 }, a: { tally: weeks(0.5), signals: 1 } }, span, 2).best?.key === "a");

  const state = emptyState(new Date().toISOString());
  record(state, "15m", "M15-a", good, { minutes: 1, pairs: 2, costPct: 0.1 });
  record(state, "15m", "M15-b", gone, { minutes: 1, pairs: 2, costPct: 0.1 });
  check("a good one gets a number and is watched; a refused one is remembered and gets none", state.configs.filter((x) => x.tf === "15m").map((x) => `${x.id} ${x.status}`).join() === "M15.0 BASELINE,M15.1 SHADOW" && state.history.length === 2 && state.history[1].config === null && state.history[1].opened);
  check("the report reads back as it was written", stateSchema.safeParse(JSON.parse(JSON.stringify(state))).success);
  const evil = JSON.parse(JSON.stringify(state));
  evil.configs[3].patch = { set: { minStop: 0.01 } };
  check("a report with a value off the list is refused whole", !stateSchema.safeParse(evil).success);
}

console.log("6. What must be shown before a change");
const guard = DEFAULT_SETTINGS.lab;
const weekly = (from: number, n: number, trades: number, r: number): Tally => Object.fromEntries(Array.from({ length: n }, (_, i) => [from + i, [trades, trades * r + (i % 2 ? 1 : -1), trades / 2, trades, trades, trades]]));
const W0 = Math.floor(Date.now() / T.WEEK) - 12;
const shadow = (n: number, trades: number, a: number, b: number, id = "M15.1", base = "M15.0") => ({
  [id]: { tf: "15m" as const, fromMs: W0 * T.WEEK, toMs: (W0 + n) * T.WEEK, tally: weekly(W0, n, trades, a), signals: 1 }, [base]: { tf: "15m" as const, fromMs: W0 * T.WEEK, toMs: (W0 + n) * T.WEEK, tally: weekly(W0, n, trades, b), signals: 1 },
});
{
  const c = { stage: "SHADOW", rules: LAB_RULES, verdict: "VALIDATED" };
  const say = (by: ReturnType<typeof shadow>, x = c, who: "USER" | "SYSTEM" = "USER") => R.promotionProblem(x, R.compareForward(by, "M15.1", "M15.0"), guard, who);
  check("enough days, trades and lead are enough", say(shadow(10, 40, 0.2, -0.1)) === null, say(shadow(10, 40, 0.2, -0.1)));
  check("three weeks are not", say(shadow(3, 80, 0.2, -0.1))?.startsWith("Watched for 21 of 28") === true);
  check("few trades are not", say(shadow(6, 5, 0.2, -0.1))?.includes("trades on new candles") === true);
  check("being behind is not", say(shadow(10, 40, -0.2, 0.1))?.includes("needed") === true);
  check("older rules are not", say(shadow(10, 40, 0.2, -0.1), { ...c, rules: "v5/1" }) !== null);
  check("losing less may be approved by you, never by the server", say(shadow(10, 40, 0.2, -0.1), { ...c, verdict: "LOSES_LESS" }) === null && say(shadow(10, 40, 0.2, -0.1), { ...c, verdict: "LOSES_LESS" }, "SYSTEM") !== null);
  check("no results are not", R.promotionProblem(c, null, guard, "USER") !== null);
  check("asking first is the default", !guard.autoPromote && guard.autoRollback);
  const row = { id: "M15.1", replacedId: "M15.0", activatedAt: new Date(W0 * T.WEEK) };
  check("clearly worse than before it asks to go back", R.rollbackReason(shadow(10, 40, -0.3, 0.1), row, guard) !== null && R.rollbackReason(shadow(10, 40, 0.1, 0.1), row, guard) === null && R.rollbackReason(shadow(2, 200, -0.3, 0.1), row, guard) === null);
}

if (!new URL(process.env.DATABASE_URL ?? "postgresql://x/none").pathname.endsWith("_test")) {
  console.log("\nThe part with a database was left out: DATABASE_URL does not end in _test.");
} else {
  const { eq, sql } = await import("drizzle-orm");
  const { db } = await import("../src/db");
  const schema = await import("../src/db/schema");
  const sync = await import("../src/lib/lab/sync");
  const { act, control } = await import("../src/lib/lab/control");
  const { rulesByTimeframe } = await import("../src/lib/engine/presets");
  const { recordFound } = await import("../src/lib/engine/ledger");
  const { getSettings, saveSettings } = await import("../src/lib/settings");
  const { forgetAnswers } = await import("../src/lib/answers");
  const { Center } = await import("../src/components/ControlCenter");
  const { newTrade } = await import("../src/lib/engine/trade");
  const { signalConfigs, signalConfigEvents, labReports, signalLedger } = schema;
  await db.execute(sql`truncate signal_configs, signal_config_events, lab_reports, signal_ledger, alerts, app_settings restart identity cascade`);
  R.forgetConfigs(); sync.forgetLab(); forgetAnswers();
  const stageOf = async (id: string) => (await db.select().from(signalConfigs).where(eq(signalConfigs.id, id)))[0]?.stage;

  console.log("7. The register");
  const first = await rulesByTimeframe();
  check("each timeframe starts with the rules in the code", SIGNAL_TIMEFRAMES.map((tf) => first[tf].signals.configId).join() === "M15.0,H1.0,H4.0" && SIGNAL_TIMEFRAMES.every((tf) => first[tf].signals.settings === first[tf].settings));
  const at = new Date(Date.now() + 1000).toISOString();
  const state = emptyState(at);
  const make = (id: string, patch: object, verdict = "VALIDATED") => ({ id, tf: "15m" as const, parent: "M15.0", patch, hash: S.patchHash(patch), rules: LAB_RULES, status: "SHADOW" as const, verdict, reason: "Better on unseen data", createdAt: at, run: "M15-x", evidence: null });
  state.configs.push(make("M15.1", { set: { minStop: 3 } }), make("M15.2", { skip: ["*|RANGING|*"] }));
  state.shadow = { at, dataToMs: Date.now(), by: shadow(10, 40, 0.2, -0.1) };
  const load = async () => JSON.parse(JSON.stringify(state));
  await sync.labRound(await getSettings(), load);
  check("what the job found is watched, and nothing starts to run", (await stageOf("M15.1")) === "SHADOW" && (await R.runningConfigs())["15m"].id === "M15.0");
  state.configs[3] = make("M15.1", { set: { minStop: 6 } });
  await sync.labRound(await getSettings(), load);
  check("the values of a known configuration never change", JSON.stringify((await db.select().from(signalConfigs).where(eq(signalConfigs.id, "M15.1")))[0].patch) === '{"set":{"minStop":3}}');
  await sync.labRound(await getSettings(), async () => ({ ...JSON.parse(JSON.stringify(state)), configs: [make("M15.9", { set: { minStop: 0.01 } })] }));
  check("a report that breaks the rules is refused and the page says so", (await stageOf("M15.9")) === undefined && sync.labClock().error !== null);
  check("without new candles of its own it cannot be activated", (await fails(() => act({ action: "activate", id: "M15.2" }, "")))?.includes("no results") === true && (await stageOf("M15.2")) === "SHADOW");
  await act({ action: "activate", id: "M15.1" }, "Test");
  const rules = await rulesByTimeframe();
  check("after approval it runs on its own timeframe only", rules["15m"].signals.configId === "M15.1" && rules["15m"].signals.settings.opportunities.minStopAtr === 3 && rules["1h"].signals.configId === "H1.0");
  check("the strict strategy does not see it", rules["15m"].settings.opportunities.minStopAtr === 1.5);
  check("the one before is kept", (await stageOf("M15.0")) === "RETIRED");
  await act({ action: "rollback", tf: "15m" }, "Test");
  check("going back takes one step", (await R.runningConfigs())["15m"].id === "M15.0" && (await stageOf("M15.1")) === "RETIRED");
  check("there is nothing behind the rules in the code", (await fails(() => act({ action: "rollback", tf: "15m" }, ""))) !== null);
  const log = await db.select().from(signalConfigEvents);
  check("every step was written down with who made it", log.filter((e) => e.actor === "USER").length === 4 && log.filter((e) => e.actor === "LAB").length === 2, log.map((e) => `${e.actor} ${e.configId} ${e.toStage}`));

  console.log("8. By itself");
  state.configs.push(make("M15.3", { set: { minStop: 4 } }));
  state.shadow = { at, dataToMs: Date.now(), by: shadow(10, 40, 0.2, -0.1, "M15.3") };
  await sync.labRound(await getSettings(), load);
  check("a proven one waits while asking first is on", (await stageOf("M15.3")) === "SHADOW");
  await act({ action: "set", lab: { autoPromote: true } }, "");
  await sync.labRound(await getSettings(), load);
  check("with automatic promotion it starts, through the same checks", (await R.runningConfigs())["15m"].id === "M15.3");
  await db.update(signalConfigs).set({ activatedAt: new Date(W0 * T.WEEK) }).where(eq(signalConfigs.id, "M15.3"));
  state.shadow = { at, dataToMs: Date.now(), by: shadow(10, 40, -0.3, 0.1, "M15.3") };
  await act({ action: "set", lab: { autoPromote: false } }, "");
  await sync.labRound(await getSettings(), load);
  check("clearly worse on new candles, it goes back by itself and says so", (await R.runningConfigs())["15m"].id === "M15.0" && (await db.$count(schema.alerts, eq(schema.alerts.type, "CONFIG_CHANGED"))) === 2, await R.runningConfigs());
  await db.update(signalConfigs).set({ stage: "ACTIVE", activatedAt: new Date(), rules: "v5/1" }).where(eq(signalConfigs.id, "M15.2"));
  R.forgetConfigs();
  check("one measured with other rules never runs, whatever its stage", (await R.runningConfigs())["15m"].id === "M15.0");
  await db.update(signalConfigs).set({ stage: "REJECTED" }).where(eq(signalConfigs.id, "M15.2"));
  await saveSettings({ lab: { ...(await getSettings()).lab, enabled: false } });
  let read = 0;
  await sync.labRound(await getSettings(), async () => { read++; return null; });
  check("paused, nothing is read", read === 0);
  await saveSettings({ lab: { ...(await getSettings()).lab, enabled: true } });

  console.log("9. The record of each signal");
  const candles = frame("15m"), base = S.baseSettings("15m");
  base.opportunities = { ...base.opportunities, maxCostShare: 0.3, grades: { A: 75, B: 60, C: 0 } };
  const { readChart } = await import("../src/lib/engine/opportunityFeed");
  const end = (candles.at(-1)?.closeTimeMs ?? 0) + 1;
  const { found } = readChart({ symbol: "ETHUSDT", exchange: "TEST" }, "15m", candles, { "1h": frame("1h"), "4h": frame("4h"), "1d": frame("1d") }, base, end, undefined, "M15.0");
  const ctx = { exchange: "TEST", costPct: 0.19, version: "v6", limits: DEFAULT_SETTINGS.candlesPerTimeframe, now: end };
  await recordFound(found.map((f) => ({ ...f, inWindow: true, state: newTrade() })), ctx);
  const rows = await db.select().from(signalLedger);
  const c0 = rows[0]?.context as { readings: { rsi: number }; parts: Record<string, number>; strategies: string[] } | undefined;
  check("it holds the market, the configuration, the indicator values and the parts of the score", rows.length > 0 && rows.every((r) => r.regime && r.configId === "M15.0") && typeof c0?.readings.rsi === "number" && Object.keys(c0.parts).length === 5 && c0.strategies.length > 0, rows[0]);
  await recordFound(found.map((f) => ({ ...f, inWindow: true, configId: "M15.7", regime: "OTHER", context: undefined })), ctx);
  const later = await db.select().from(signalLedger);
  check("a later configuration cannot rewrite it", later.every((r) => r.configId === "M15.0" && r.regime !== "OTHER" && r.context !== null) && later.some((r) => r.closedAt));
  const [report] = await sync.explainLedger(Date.now());
  check("the server explains its own signals, and tells the settled ones apart", report.tf === "15m" && report.counts.found === rows.length && report.all.trades >= report.settled.trades && report.counts.withoutContext === 0, report.counts);
  await sync.explainLedger(Date.now());
  check("one explanation a day", (await db.$count(labReports, eq(labReports.kind, "LEDGER"))) === 1);

  console.log("10. The page");
  const data = JSON.parse(JSON.stringify(await control()));
  const html = renderToStaticMarkup(createElement(Center, { data, error: null, message: null, locked: false, run: async () => undefined }));
  check("it shows the running configuration, the log and the switches", ["M15.0", "Control center", "Allow automatic promotion", "Pause: take in no new results", "What runs now"].every((x) => html.includes(x)));
  check("without a study it says so and shows no made-up figures", html.includes("Not diagnosed yet") && html.includes("No study of M15"));
}

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
