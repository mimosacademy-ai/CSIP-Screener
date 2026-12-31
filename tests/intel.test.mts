/** The intelligence layer without a database: regimes, quality, exposure, statistics, judging, the search space and the roles. */
import "./env.mts";
import { DEFAULT_SETTINGS, PRESETS, PRODUCTION_SIGNAL_TIMEFRAMES, SIGNAL_TIMEFRAMES, type AppSettings } from "../src/lib/config";
import { applyPresetToSettings, presetForTimeframe } from "../src/lib/engine/presets";
import { buildSeries } from "../src/lib/engine/confluence";
import type { CandleLike } from "../src/lib/indicators/core";
import { correlation, exposureOf } from "../src/lib/intel/exposure";
import { breadthOf } from "../src/lib/intel/market";
import { beat, CREW, crewOf, emit, LOAD, on, orchestra, ROUTES, serverLoad, settled } from "../src/lib/intel/orchestrator";
import { performanceOf, type Closed } from "../src/lib/intel/performance";
import { qualityOf, type QualityInput } from "../src/lib/intel/quality";
import { rawRegime, regimePath, REGIMES } from "../src/lib/intel/regime";
import { regimeOf } from "../src/lib/engine/regime";
import { rollbackReasons } from "../src/lib/intel/rollback";
import { choose, judge, rank } from "../src/lib/research/judge";
import { regimeProfiles } from "../src/lib/research/adaptive";
import { applyPoint, around, asVersionParams, AXES, coarse, pointKey, pointProblem } from "../src/lib/research/space";
import { requiredBelief, splitPeriod, within } from "../src/lib/research/split";
import { atCost, beats, believe, calibrate, metrics, monteCarlo, type T } from "../src/lib/research/stats";
import { atOnce, comboKey, COMBOS, prepare, prepareInSteps, runCombo, runRules } from "../src/lib/research/variants";
import { sanitizeSettingsPatch } from "../src/lib/settings-validator";
import type { FeatureReading } from "../src/lib/indicators/features";

let pass = 0, fail = 0;
const check = (label: string, ok: boolean, detail: unknown = "") => { if (ok) pass++; else fail++; console.log(`  ${ok ? "✓" : "✗"} ${label}${ok ? "" : ` :: ${typeof detail === "string" ? detail : JSON.stringify(detail)}`}`); };
const section = (t: string) => console.log(`\n${t}`);
const s: AppSettings = structuredClone(DEFAULT_SETTINGS);
const H = 3_600_000;
const DAY = 24 * H;

/** A walk with a slow swing, the same every time. */
function walk(n: number, tf = H, seed = 5): CandleLike[] {
  let a = seed, price = 100;
  const rnd = () => ((a = (Math.imul(a, 1103515245) + 12345) & 0x7fffffff) / 0x7fffffff);
  return Array.from({ length: n }, (_, i) => {
    const open = price;
    const close = open * (1 + (rnd() - 0.5) * 0.02 + Math.sin(i / 90) * 0.002);
    price = close;
    const at = 1_600_000_000_000 - (1_600_000_000_000 % tf) + i * tf;
    return { openTimeMs: at, closeTimeMs: at + tf - 1, open, close, high: Math.max(open, close) * (1 + rnd() * 0.006), low: Math.min(open, close) * (1 - rnd() * 0.006), volume: 100 + rnd() * 900, closed: true } as unknown as CandleLike;
  });
}

section("Market regime");
{
  const candles = walk(1_400);
  const series = buildSeries(candles, s);
  const whole = regimePath(series);
  check("every candle has one of the named regimes", whole.path.every((r) => REGIMES.includes(r)));
  check("the regime changes in the test data", whole.changes.length > 3, whole.changes.length);
  // The test that matters: a candle that comes later cannot change what was said earlier.
  let same = true;
  for (const n of [700, 900, 1_111, 1_300]) {
    const part = candles.slice(0, n);
    const { path } = regimePath(buildSeries(part, s));
    if (path.some((r, i) => r !== whole.path[i])) same = false;
  }
  check("later candles never change an earlier regime", same);
  const gaps = whole.changes.map((c, i) => (i ? c.atMs - whole.changes[i - 1].atMs : H * 9));
  check("a regime holds for at least two candles", gaps.every((x) => x >= 2 * H), Math.min(...gaps) / H);
  let flips = 0;
  const raw = candles.map((_, i) => whole.path[i]);
  for (let i = 1; i < raw.length; i++) if (raw[i] !== raw[i - 1]) flips++;
  check("each change is on record", flips === whole.changes.length, [flips, whole.changes.length]);
  const f = (o: Partial<FeatureReading>) => ({ ema20: 3, ema50: 2, ema200: 1, emaStack: 1, slopeAtr: 0.4, atrRank: 0.5, rangePos: 0.5, ...o }) as FeatureReading;
  check("a slope of 0.4 does not start a trend", rawRegime(f({}), "RANGING") === "RANGING");
  check("the same slope keeps one that is in force", rawRegime(f({}), "WEAK_BULL") === "WEAK_BULL");
  check("a steep slope in order is a strong trend", rawRegime(f({ slopeAtr: 1.5 })) === "STRONG_BULL" && rawRegime(f({ ema20: 1, ema50: 2, ema200: 3, emaStack: -1, slopeAtr: -1.5 } as Partial<FeatureReading>)) === "STRONG_BEAR");
  check("without a trend volatility decides", rawRegime(f({ slopeAtr: 0, atrRank: 0.97 })) === "HIGH_VOLATILITY" && rawRegime(f({ slopeAtr: 0, atrRank: 0.05 })) === "LOW_VOLATILITY");
  check("too few candles are uncertain", rawRegime(f({ ema200: null })) === "UNCERTAIN");
  check("a missing volatility rank never becomes calm ranging", rawRegime(f({ slopeAtr: 0, atrRank: null })) === "UNCERTAIN" && regimeOf(f({ emaStack: 0, slopeAtr: 0, atrRank: null })) === "UNKNOWN" && regimeOf(null) === "UNKNOWN");
  check("a confirmed trend does not depend on an unavailable volatility rank", rawRegime(f({ slopeAtr: 1.5, atrRank: null })) === "STRONG_BULL" && regimeOf(f({ slopeAtr: 1.5, atrRank: null })) === "TRENDING_BULL");
  check("the last reading explains itself", (whole.last?.evidence.length ?? 0) >= 3 && (whole.last?.confidence ?? -1) >= 0 && (whole.last?.confidence ?? 101) <= 100);
  const b = breadthOf([{ regime: "STRONG_BULL", emaSide: 1 }, { regime: "WEAK_BULL", emaSide: 1 }, { regime: "RANGING", emaSide: -1 }, { regime: "WEAK_BEAR", emaSide: -1 }]);
  check("breadth counts both sides", b.charts === 4 && b.bullPct === 50 && b.bearPct === 25 && b.aboveEmaPct === 50, b);
}

section("Signal quality stays in five parts");
{
  const base: QualityInput = {
    setup: { score: 85, rating: "A", gates: [{ name: "HTF", pass: true, reason: "" }], missing: [], entry: 100, stop: 98, tp1: 104, netRr: 1.9, stopAtr: 1.5 } as unknown as QualityInput["setup"],
    direction: "LONG", flow: null, problems: [], price: 100.1, priceAgeMs: 3_000, validity: "VALID", risk: { allowed: true, overLimit: false, failed: [] }, record: null,
  };
  const level = (o: Partial<QualityInput>, key: string) => qualityOf({ ...base, ...o }, s).parts.find((p) => p.key === key)?.level;
  const q = qualityOf(base, s);
  check("five parts and no total", q.parts.length === 5 && !("total" in q) && !("probability" in q));
  check("without results statistics are unknown, whatever the score", level({}, "STATISTICS") === "UNKNOWN");
  check("29 trades are not enough", level({ record: { trades: 29, expectancy: 1, low: 0.5, source: "x" } }, "STATISTICS") === "UNKNOWN");
  check("a gain that could be chance is only fair", level({ record: { trades: 60, expectancy: 0.2, low: -0.1, source: "x" } }, "STATISTICS") === "FAIR");
  check("a loss over enough trades is poor", level({ record: { trades: 60, expectancy: -0.1, low: -0.3, source: "x" } }, "STATISTICS") === "POOR");
  check("price that ran away makes the entry poor", level({ price: 101.5 }, "EXECUTION") === "POOR");
  check("a missed entry is poor", level({ validity: "ENTRY MISSED" }, "EXECUTION") === "POOR");
  check("without a price the entry is unknown", level({ price: null, priceAgeMs: null }, "EXECUTION") === "UNKNOWN");
  check("a veto is shown as one", level({ risk: { allowed: false, overLimit: false, failed: ["Stop"] } }, "RISK") === "POOR");
  check("a full account is not a bad setup", level({ risk: { allowed: false, overLimit: true, failed: ["Open trades"] } }, "RISK") === "FAIR");
  check("an old price lowers the data part", level({ priceAgeMs: 90_000 }, "DATA") === "FAIR");
}

section("Exposure");
{
  const p = (sym: string, direction = "LONG") => ({ symbol: sym, direction, riskPct: 0.5 });
  check("four that move as one are one bet", Math.abs(exposureOf([p("A"), p("B"), p("C"), p("D")], () => 1).independentBets - 1) < 1e-9);
  check("four that have nothing in common are four", Math.abs(exposureOf([p("A"), p("B"), p("C"), p("D")], () => 0).independentBets - 4) < 1e-9);
  check("a pair that cannot be compared counts as moving together", exposureOf([p("A"), p("B")], () => null).independentBets === 1);
  check("opposite sides of one move offset each other", exposureOf([p("A"), p("B", "SHORT")], () => 1).effectiveRiskPct < 1e-9);
  const c = walk(100).map((x) => ({ openTimeMs: x.openTimeMs, close: x.close }));
  check("a series moves with itself", Math.abs((correlation(c, c) ?? 0) - 1) < 1e-9);
  check("under 30 shared candles is no answer", correlation(c.slice(0, 20), c) === null);
}

const trade = (o: Partial<T>): T => ({ symbol: "A", long: true, at: 0, exit: H, r: 1, risk: 1, hold: 1, regime: "RANGING", ...o });
/** `n` trades over `days` with an average that is set, and noise that is not. */
function trades(n: number, average: number, o: { from?: number; days?: number; seed?: number; symbols?: number } = {}): T[] {
  let a = o.seed ?? 3;
  const rnd = () => ((a = (Math.imul(a, 1103515245) + 12345) & 0x7fffffff) / 0x7fffffff);
  const raw = Array.from({ length: n }, () => (rnd() < 0.4 ? 1.8 : -1));
  const m = raw.reduce((x, y) => x + y, 0) / n;
  return raw.map((r, i) => { const at = (o.from ?? 0) + ((i + 0.3) / n) * (o.days ?? 300) * DAY; return trade({ symbol: `P${i % (o.symbols ?? 10)}`, at, exit: at + H, r: r - m + average }); });
}

section("Statistics");
{
  const m = metrics([trade({ r: 2 }), trade({ r: -1, at: H, exit: 2 * H }), trade({ r: -1, at: 2 * H, exit: 3 * H }), trade({ r: 1, at: 3 * H, exit: 4 * H })], 0.2);
  check("expectancy, win rate and profit factor", m.expectancy === 0.25 && m.winRate === 0.5 && m.profitFactor === 1.5, m);
  check("deepest fall and losing streak", m.maxDrawdown === 2 && m.losingStreak === 2);
  check("before costs is after costs plus the costs", Math.abs(m.gross - 0.45) < 1e-9);
  check("an empty list has no win rate", metrics([], 0.2).winRate === null && metrics([], 0.2).trades === 0);
  check("double the costs take the costs once more", Math.abs(atCost([trade({ r: 1, risk: 2 })], 0.2, 0.4)[0].r - 0.9) < 1e-9);
  check("a clear gain is believed", (believe(trades(400, 0.4))?.above ?? 0) > 0.99);
  check("a zero average is not", (believe(trades(400, 0))?.above ?? 1) < 0.9);
  check("under eight weeks there is no belief", believe(trades(100, 1, { days: 30 })) === null);
  check("a better list beats a worse one", (beats(trades(400, 0.5), trades(400, -0.2, { seed: 9 })) ?? 0) > 0.97);
  const mc = monteCarlo(trades(200, 0.1));
  check("chance can make a deeper fall than the middle one", mc !== null && mc.drawdown95 > mc.medianDrawdown);
  check("the same input gives the same answer", JSON.stringify(monteCarlo(trades(200, 0.1))) === JSON.stringify(mc));
}

section("Is the score a chance?");
{
  const scored = (won: (score: number, u: number) => boolean) => { let a = 21; const rnd = () => ((a = (Math.imul(a, 1103515245) + 12345) & 0x7fffffff) / 0x7fffffff); return Array.from({ length: 900 }, (_, i) => { const score = 70 + Math.floor(rnd() * 30); return { at: i * DAY, exit: i * DAY + H, r: won(score, rnd()) ? 1 : -1, score }; }); };
  check("a score that tells winners apart is calibrated", calibrate(scored((x, u) => u < (x - 65) / 40)).calibrated);
  const none = calibrate(scored((_, u) => u < 0.5));
  check("a score that says nothing is not", !none.calibrated && /not calibrated/.test(none.note), none.note);
  const few = calibrate(scored(() => true).slice(0, 60));
  check("too few trades say so and give no number", !few.calibrated && few.brier === null && few.needed > 0);
}

section("The last part of the history");
{
  const split = splitPeriod(0, 1_000);
  check("60, 20 and 20 percent, without a gap or an overlap", split.train.toMs === 600 && split.validation.fromMs === 600 && split.validation.toMs === 800 && split.final.fromMs === 800 && split.final.toMs === 1_000);
  check("a trade across the border belongs to neither side", !within([trade({ at: 590, exit: 610 })], split.train).length && !within([trade({ at: 590, exit: 610 })], split.validation).length);
  check("more looks need more proof", requiredBelief(1) === 0.95 && requiredBelief(20) === 0.9975);
}

section("Judging a candidate");
{
  const split = splitPeriod(0, 1_000 * DAY);
  const good = trades(1_500, 0.45, { days: 1_000 });
  const poor = trades(1_500, -0.1, { days: 1_000, seed: 8 });
  const chance = { sums: Array(40).fill(-20), counts: Array(40).fill(300) };
  const input = { trades: good, baseline: poor, split, costPct: 0.19, looks: 17, chance: null, neighbours: [good, good] };
  const v = judge(input);
  check("without a comparison with chance nothing is a candidate", v.verdict !== "CANDIDATE" && v.checks.find((c) => c.name === "Better than random entries")?.pass === false);
  check("every other check passes for a strong result", v.checks.filter((c) => !c.pass).length === 1, v.checks.filter((c) => !c.pass));
  check("with one, the strong result is a candidate", judge({ ...input, chance }).verdict === "CANDIDATE", judge({ ...input, chance }).checks.filter((c) => !c.pass));
  check("a losing result is rejected", judge({ ...input, trades: poor }).verdict === "REJECTED");
  check("few trades are insufficient", judge({ ...input, trades: trades(200, 0.2, { days: 1_000 }) }).verdict === "INSUFFICIENT");
  check("a gain from one pair alone is caught", judge({ ...input, trades: good.map((t) => (t.symbol === "P1" ? { ...t, r: t.r + 5 } : { ...t, r: t.r - 0.6 })) }).checks.find((c) => c.name === "Not one pair")?.pass === false);
  const overfit = [...trades(600, 0.5, { days: 590 }), ...trades(200, -0.2, { from: 600 * DAY, days: 190 })];
  const choice = choose(rank(new Map([["X", overfit]]), split, 0.19));
  check("a result that fails in validation never opens the last part", choice.key === null, choice);
  check("a good one does", choose(rank(new Map([["X", good], ["Y", poor]]), split, 0.19)).key === "X");
  const order = rank(new Map([["LUCKY", [...trades(100, -0.5, { days: 590 }), ...trades(300, 3, { from: 600 * DAY, days: 190 })]], ["X", good]]), split, 0.19);
  check("the order uses the training part only", order[0].key === "X");
  const profile = regimeProfiles(new Map([["BASE", poor], ["X", good]]), "BASE", split, 0.19);
  check("a regime gets a profile only when it wins twice", profile[0].answer === "PROFILE" && regimeProfiles(new Map([["BASE", good], ["X", poor]]), "BASE", split, 0.19)[0].answer === "SAME");
}

section("The search space");
{
  const list = coarse(s, 60);
  check("points are inside the limits", list.every((p) => pointProblem(p) === null));
  check("no point is tried twice", new Set(list.map(pointKey)).size === list.length);
  check("the same seed gives the same points", JSON.stringify(coarse(s, 60)) === JSON.stringify(list));
  const before = JSON.stringify(s);
  list.forEach((p) => applyPoint(s, p));
  check("trying a point leaves the settings alone", JSON.stringify(s) === before);
  check("a value outside the limits is refused", pointProblem({ minScore: 10 }) !== null && pointProblem({ riskPerTradePct: 5 }) !== null);
  check("risk limits are not among the parameters", !Object.keys(AXES).some((k) => /risk|leverage|maxOpen|dailyLoss/i.test(k)));
  check("inner values of an indicator cannot become a version", asVersionParams({ wtChannel: 9 }) === null && asVersionParams({ minScore: 75 }) !== null);
  check("neighbours differ by one step", around({ minScore: 75 }, s).length > 0 && around({ minScore: 75 }, s).every((p) => pointProblem(p) === null));
  check("17 combinations, each once", COMBOS.length === 17 && new Set(COMBOS.map(comboKey)).size === 17);
}

section("Replay for research");
{
  const all = walk(1_600);
  const cut = 1_250;
  const cfg = { ...s, minScore: 0 } as AppSettings;
  const full = prepare("T", "1h", all, {}, cfg);
  const part = prepare("T", "1h", all.slice(0, cut), {}, cfg);
  const edge = all[cut - 1].closeTimeMs;
  let checked = 0, equal = true;
  for (const c of COMBOS) {
    const a = runCombo(full, c, cfg).trades.filter((t) => t.exit < edge);
    const b = runCombo(part, c, cfg).trades.filter((t) => t.exit < edge);
    checked += a.length;
    if (JSON.stringify(a) !== JSON.stringify(b)) equal = false;
  }
  check(`trades that ended are the same with or without later candles (${checked} compared)`, equal && checked > 100);
  check("done in steps or at once, the result is the same", JSON.stringify(runCombo(atOnce(prepareInSteps("T", "1h", all, {}, cfg)), ["SMC"], cfg)) === JSON.stringify(runCombo(full, ["SMC"], cfg)));
  const own = runRules("T", "1h", all, {}, cfg);
  check("the running rules can be replayed", Array.isArray(own.trades) && own.trades.every((t) => t.exit > t.at && Number.isFinite(t.r)));
}

section("Settings of research");
{
  const r = sanitizeSettingsPatch({ research: { enabled: true, pairs: 5_000, unitSeconds: 1, dutyPct: 900 }, opportunities: s.opportunities });
  check("research and the opportunity switch can be saved", r.rejected.length === 0 && r.patch.research?.enabled === true && r.patch.opportunities?.enabled === true, r);
  check("research stays inside its limits", (r.patch.research?.pairs ?? 999) <= 100 && (r.patch.research?.unitSeconds ?? 0) >= 15 && (r.patch.research?.dutyPct ?? 999) <= 100, r.patch.research);
  check("it is off unless someone turns it on", DEFAULT_SETTINGS.research.enabled === false);
}

section("Production H1/H4 and research M15");
{
  const rules = Object.fromEntries(PRODUCTION_SIGNAL_TIMEFRAMES.map((tf) => [tf, { ...presetForTimeframe(tf), settings: applyPresetToSettings(presetForTimeframe(tf).config, s) }]));
  check("production H1 and H4 each have a preset of their own", PRODUCTION_SIGNAL_TIMEFRAMES.join() === "1h,4h" && Object.entries(rules).map(([tf, r]) => `${tf} ${r.id}`).join() === "1h intraday,4h swing");
  check("each production preset is written for its own timeframe", PRODUCTION_SIGNAL_TIMEFRAMES.every((tf) => rules[tf].config.preferredTimeframe === tf && rules[tf].config.signalTimeframes.join() === tf));
  check("normal preset application keeps production at H1/H4", Object.values(PRESETS).every((p) => applyPresetToSettings(p, s).signalTimeframes.join() === "1h,4h"));
  check("explicit research can still use the M15 Scalper preset", applyPresetToSettings(PRESETS.scalper, s, { research: true }).signalTimeframes.join() === "15m" && PRESETS.scalper.preferredTimeframe === "15m");
  const own = PRODUCTION_SIGNAL_TIMEFRAMES.map((tf) => rules[tf].settings);
  check("volatility limits, entry window in hours and reward differ", new Set(own.map((x) => x.maxAtrPctOfPrice)).size === 2 && new Set(own.map((x) => x.minRiskReward)).size === 2 && new Set(own.map((x, i) => x.entryExpiryCandles * [1, 4][i])).size === 2);
  check("H1 opportunities have the wider stop that held up in the study, H4 keeps the default", own.map((x) => x.opportunities.minStopAtr).join() === "2,1.5");
  check("risk limits are the same for all", new Set(own.map((x) => JSON.stringify(x.risk))).size === 1);
}

section("When to go back");
{
  check("no advice on a few ordinary trades", rollbackReasons([1, -1, 1.5, -1], [0.2]).length === 0);
  check("eight losses in a row", rollbackReasons(Array(8).fill(-0.5), []).length === 1);
  check("worse than the version before", rollbackReasons([...Array(8)].flatMap(() => [0.5, -1]), Array(20).fill(0.1)).some((x) => x.includes("per trade")));
}

section("Results by group");
{
  const row = (o: Partial<Closed>): Closed => ({ symbol: "A", tf: "1h", direction: "LONG", version: "v6", rating: "A", score: 82, regime: "RANGING", atrRank: 0.5, openedAt: 0, closedAt: H, r: 1, riskPct: 1, confirmations: "SMC + EMA", ...o });
  const p = performanceOf([row({}), row({ tf: "4h", r: -1, score: 91 }), row({ r: 0.5 })], 0.19);
  check("groups add up to the whole", Object.values(p.groups).every((g) => g.reduce((a, x) => a + x.trades, 0) === 3), p.groups);
  check("three trades give no calibration", !p.calibration.calibrated);
  check("no trades is an empty answer", performanceOf([], 0.19).total.trades === 0);
}

section("Roles and events");
{
  check("twelve agents, each with a limit", Object.keys(CREW).length === 12 && Object.values(CREW).every((c) => c.limit.length > 10));
  check("events stored under the former names still find their agent", JSON.stringify(crewOf(["HUNTER", "QUALITY", "RISK", "NOBODY"])) === '["SIGNALS","TECHNICAL","RISK"]');
  check("every event goes to a role that exists", Object.values(ROUTES).every((r) => r.agents.length > 0 && r.agents.every((a) => a in CREW)));
  const done: string[] = [];
  let ran = 0;
  on("MARKET_READ", async (e) => { ran++; done.push(e.key); });
  on("SIGNAL_ENDED", async (e) => { done.push(e.key); });
  on("RESEARCH_WINDOW", async () => { throw new Error("broken on purpose"); });
  emit("RESEARCH_WINDOW", "1");
  emit("MARKET_READ", "1");
  check("the same event is refused the second time", emit("MARKET_READ", "1") === false);
  emit("SIGNAL_ENDED", "9");
  await settled();
  check("a handler runs once", ran === 1, ran);
  check("the end of a signal goes first", done[0] === "SIGNAL_ENDED:9", done);
  check("a role that fails is reported and stops nothing", orchestra().runs.CHIEF?.lastError === "broken on purpose" && orchestra().waiting === 0);
  let t = 1_000_000;
  beat(1_000, t, 200e6);
  for (let i = 0; i < 60; i++) beat(1_000, (t += 2_500), 200e6);
  check("a slow server is noticed", serverLoad().overloaded && serverLoad().lagMs > LOAD.lagMs);
  for (let i = 0; i < 60; i++) beat(1_000, (t += 1_000), 200e6);
  check("and when it has calmed down", !serverLoad().overloaded);
  beat(1_000, (t += 3 * H), 200e6);
  check("waking after hours is not slowness", !serverLoad().overloaded);
}

console.log(`\nRESULTS: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
