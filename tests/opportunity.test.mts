/**
 * Graded opportunities: each strategy by itself, both sides, the score, the lifecycle, and that bad data gives nothing.
 * Real candles from tests/fixtures. No database and no network. Run: npm run test:opportunity
 */
import "./env.mts";
import { readFileSync } from "node:fs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { CandleLike } from "../src/lib/indicators/core";
import type { AppSettings, Direction, Timeframe } from "../src/lib/config";
import type { TradeState } from "../src/lib/engine/trade";

const { DEFAULT_SETTINGS, OPPORTUNITY_STRATEGIES, PRESET_FOR, PRESETS, SIGNAL_TIMEFRAMES, TF_MS } = await import("../src/lib/config");
const { applyPresetToSettings } = await import("../src/lib/engine/presets");
const { buildSeries } = await import("../src/lib/engine/confluence");
const { assess, detect, fairScore, findOpportunities, gradeOf, SCORE_SCALE } = await import("../src/lib/engine/opportunity");
const { barsSince, opportunitiesNow, readOpportunities, statusOf, view, WINDOW_HOURS } = await import("../src/lib/engine/opportunityFeed");
const { AGE_POINTS, AGREEMENT_POINTS, byRank, leaning, neighboursOf, rankScore, SORTS, sorter } = await import("../src/lib/engine/ranking");
const { regrade } = await import("../src/lib/settings");
const { newTrade } = await import("../src/lib/engine/trade");
const { sanitizeSettingsPatch } = await import("../src/lib/settings-validator");
const { renewRecent } = await import("../src/lib/engine/recent");
const { choose, NO_FILTER, OpportunityList, reasons } = await import("../src/components/Opportunities");

let passed = 0;
let failed = 0;
function check(label: string, ok: boolean, detail: unknown = "") {
  if (ok) passed++;
  else failed++;
  console.log(`${ok ? "  ok  " : " FAIL "} ${label}${ok || detail === "" ? "" : ` -> ${JSON.stringify(detail)?.slice(0, 600)}`}`);
}
const s = applyPresetToSettings(PRESETS.scalper, DEFAULT_SETTINGS);
const o = s.opportunities;
const Q = 15 * 60_000;
type Frames = Partial<Record<Timeframe, CandleLike[]>>;
type Recorded = { frames: Record<Timeframe, { from: number; bars: number[][] }> };
const [eth, btc] = ["eth", "btc"].map((n) => JSON.parse(readFileSync(new URL(`./fixtures/${n}-okx.json`, import.meta.url), "utf8")) as Recorded);
const frame = (tf: Timeframe, from = eth): CandleLike[] => from.frames[tf].bars.map(([open, high, low, close, volume, turnover], i) => ({ openTimeMs: from.frames[tf].from + i * TF_MS[tf], closeTimeMs: from.frames[tf].from + (i + 1) * TF_MS[tf] - 1, open, high, low, close, volume, turnover }));
const candles = frame("15m");
const htf: Frames = { "1h": frame("1h"), "4h": frame("4h"), "1d": frame("1d") };
/** The same market upside down: every price p becomes k / p, so rises are falls of the same size. */
const flip = (c: CandleLike[], k: number) => c.map((b) => ({ ...b, open: k / b.open, high: k / b.low, low: k / b.high, close: k / b.close }));
const K = candles[0].close ** 2;
const flipped = Object.fromEntries(Object.entries(htf).map(([t, c]) => [t, flip(c!, K)])) as Frames;
/** Every score, and a wider cost ceiling than the app's: the recorded charts are quiet, and these checks need enough cases. */
const rulesOf = (x: AppSettings) => ({ "15m": { settings: x } });
const all = { ...s, opportunities: { ...o, grades: { A: 75, B: 60, C: 0 }, maxCostShare: 0.15 } } as AppSettings;

console.log("1. Detection");
const series = buildSeries(candles, s);
const run = findOpportunities({ tf: "15m", candles, htf, settings: all });
const mirror = findOpportunities({ tf: "15m", candles: flip(candles, K), htf: flipped, settings: all });
{
  // With those that only the lab uses switched on; the app has them off.
  const every = { ...s, opportunities: { ...o, strategies: Object.fromEntries(OPPORTUNITY_STRATEGIES.map((k) => [k, true])) } } as AppSettings;
  const seen = { LONG: new Set<string>(), SHORT: new Set<string>() };
  for (const d of ["LONG", "SHORT"] as const) for (const c of [candles, frame("15m", btc), frame("1h"), frame("1h", btc)]) for (const list of [c, flip(c, K)]) for (let i = 210, set = buildSeries(list, s); i < list.length; i++) for (const x of detect(set, i, d, every)) seen[d].add(x);
  for (const d of ["LONG", "SHORT"] as const) check(`every strategy can start a ${d.toLowerCase()}`, OPPORTUNITY_STRATEGIES.every((k) => seen[d].has(k)), OPPORTUNITY_STRATEGIES.filter((k) => !seen[d].has(k)));
  const count = (r: typeof run, d: Direction) => r.list.filter((x) => x.direction === d).length;
  check("both sides are found on one chart", count(run, "LONG") > 0 && count(run, "SHORT") > 0, [count(run, "LONG"), count(run, "SHORT")]);
  check("turning the market upside down turns longs into shorts", Math.abs(count(run, "LONG") - count(mirror, "SHORT")) <= Math.max(3, count(run, "LONG") * 0.25), [count(run, "LONG"), count(run, "SHORT"), count(mirror, "LONG"), count(mirror, "SHORT")]);
  const off = { ...all, opportunities: { ...all.opportunities, strategies: Object.fromEntries(OPPORTUNITY_STRATEGIES.map((k) => [k, k === "PULLBACK"])) } } as AppSettings;
  const only = findOpportunities({ tf: "15m", candles, htf, settings: off });
  check("a strategy that is switched off starts nothing", only.list.length > 0 && only.list.every((x) => x.strategies.join() === "PULLBACK"));
}

console.log("2. No look ahead");
{
  // What was known at a candle does not change when later candles arrive.
  let same = true;
  for (const x of run.list.slice(0, 40)) {
    const cut = candles.slice(0, x.index + 1);
    const at = candles[x.index].closeTimeMs;
    const then = Object.fromEntries(Object.entries(htf).map(([t, c]) => [t, c!.filter((b) => b.closeTimeMs <= at)])) as Frames;
    const again = findOpportunities({ tf: "15m", candles: cut, htf: then, settings: all }).list.at(-1);
    same &&= again?.index === x.index && again.score === x.score && again.direction === x.direction && again.plan.stop === x.plan.stop;
  }
  check("the same opportunities are found without the candles after them", same);
  check("no entry before the next candle", run.list.every((x) => x.state.filledMs === null || x.state.filledMs >= x.plan.confirmedMs));
}

console.log("3. Levels and hard checks");
{
  const ok = run.list.every(({ plan: p, direction, costShare, stopAtr }) => {
    const sign = direction === "LONG" ? 1 : -1;
    return sign * (p.entry - p.stop) > 0 && sign * (p.tp[0] - p.entry) > 0 && sign * (p.tp[2] - p.tp[1]) > 0 && costShare <= all.opportunities.maxCostShare + 1e-9 && stopAtr <= o.maxStopAtr + 1e-9 && stopAtr >= o.minStopAtr - 1e-9;
  });
  check("stop, targets, stop distance and costs are within the limits on every one", ok && run.list.length > 5, run.list.length);
  const normal = [candles, frame("15m", btc), frame("1h"), frame("1h", btc)].flatMap((c, i) => findOpportunities({ tf: i < 2 ? "15m" : "1h", candles: c, htf: {}, settings: { ...s, opportunities: { ...o, grades: { A: 85, B: 70, C: 0 } } } as AppSettings }).list);
  check("with the app's own ceiling costs take 10% of the risk at most", o.maxCostShare === 0.1 && normal.length > 0 && normal.every((x) => x.costShare <= 0.1 + 1e-9), normal.length);
  const dead = candles.map((c) => ({ ...c, open: 100, high: 100.001, low: 99.999, close: 100 }));
  check("a market that does not move gives none", findOpportunities({ tf: "15m", candles: dead, htf: {}, settings: all }).list.length === 0);
  check("too few candles give none", findOpportunities({ tf: "15m", candles: candles.slice(0, 200), htf, settings: all }).list.length === 0);
  check("and the reason is counted", findOpportunities({ tf: "15m", candles: candles.slice(0, 200), htf, settings: all }).refused.Data > 0);
  check("costs that cannot be met refuse it", typeof assess(series, 300, "LONG", ["TREND"], "15m", [], { ...all, feeRatePct: 5 } as AppSettings) === "string");
  const ends = { LONG: -1, SHORT: -1 };
  check("one at a time on each side", run.list.every((x) => { const free = x.plan.confirmedMs > ends[x.direction]; ends[x.direction] = x.state.closedMs ?? Infinity; return free; }));
}

console.log("4. Score and grades");
{
  const i = run.list[0].index;
  const side = (n: number) => (["1h", "4h", "1d"] as Timeframe[]).map((tf) => ({ tf, side: n, trend: n }));
  const rate = (n: number) => assess(series, i, run.list[0].direction, ["TREND"], "15m", side(n), all);
  const sign = run.list[0].direction === "LONG" ? 1 : -1;
  const [agree, none, oppose] = [rate(sign), rate(0), rate(-sign)];
  if (typeof agree === "string" || typeof none === "string" || typeof oppose === "string") check("one with every higher timeframe against it is still found", false, [agree, none, oppose]);
  else {
    check("higher timeframes move the score by their weight and refuse nothing", agree.raw - oppose.raw === o.weights.htf && none.raw > oppose.raw && none.raw < agree.raw && agree.score > oppose.score, [agree.raw, none.raw, oppose.raw]);
    check("what agrees, what conflicts and what is missing is said", agree.supports.includes("4h side of EMA200") && oppose.against.includes("4h side of EMA200") && none.missing.includes("4h side of EMA200"));
    check("against the higher timeframes it is not called with the trend", agree.kind === "TREND_FOLLOWING" && oppose.kind === "COUNTER_TREND");
    check("A needs the higher timeframes behind it, whatever the total", gradeOf(100, agree.parts, s) !== null && gradeOf(100, oppose.parts, s) !== "A");
  }
  check("the weights add up to 100", Object.values(o.weights).reduce((a, b) => a + b, 0) === 100);
  check("the grades go down", o.grades.A > o.grades.B && o.grades.B > o.grades.C && o.grades.C > 0);
  check("below C nothing is shown", findOpportunities({ tf: "15m", candles, htf, settings: s }).list.every((x) => x.score >= o.grades.C));
}

console.log("5. Where it stands");
{
  const x = run.list.find((y) => y.direction === "LONG")!;
  const { plan } = x;
  const row = { ...x, symbol: "ETHUSDT", exchange: "OKX", tf: "15m" as const, id: "x", state: newTrade() as TradeState | null };
  const t0 = plan.confirmedMs + 60_000;
  const at = (price: number | null, now = t0, state: TradeState | null = row.state) => view({ ...row, state }, 0.19, now, { price });
  const below = plan.zoneLow - (plan.zoneLow - plan.stop) * 0.3;
  check("confirmed but not reached: READY, and not in the zone", at(below).status === "READY" && !at(below).inZone);
  check("price at the trigger: TRIGGERED", at(plan.zoneLow).status === "TRIGGERED" && at(plan.zoneLow).openR !== null);
  check("the stop first: INVALIDATED", at(plan.stop * 0.999).status === "INVALIDATED");
  check("the window over: EXPIRED", at(below, plan.entryExpiresMs).status === "EXPIRED");
  check("no price: it stays as it was and is never in the zone", at(null).status === "READY" && !at(null).inZone);
  check("only forming: WATCHING, whatever the price does", at(plan.zoneLow, t0, null).status === "WATCHING" && at(plan.zoneLow, t0, null).openR === null);
  check("an entry that ended is CLOSED, not expired", statusOf({ ...newTrade(), phase: "CLOSED", status: "STOP_LOSS_HIT", fill: 1, r: -1 }, 0, 1) === "CLOSED");
  const now = candles.at(-1)!.closeTimeMs + 1;
  const kept = readOpportunities({ symbol: "ETHUSDT", exchange: "OKX" }, "15m", candles, htf, all, now);
  check("only the last 24 hours, and each id once", kept.length > 0 && kept.every((r) => r.plan.confirmedMs >= now - 86_400_000 || r.state?.phase === "OPEN") && new Set(kept.map((r) => r.id)).size === kept.length, kept.length);
}

console.log("6. Three timeframes, one scale");
{
  for (const tf of SIGNAL_TIMEFRAMES) {
    const q = SCORE_SCALE[tf]!;
    check(`${tf}: its own 60%, 75% and 90% become 55, 70 and 85`, fairScore(q[0], tf) === 55 && fairScore(q[1], tf) === 70 && fairScore(q[2], tf) === 85);
    const line = Array.from({ length: 101 }, (_, n) => fairScore(n, tf));
    check(`${tf}: more raw points never give a lower score, from 0 to 100`, line[0] === 0 && line[100] === 100 && line.every((v, n) => n === 0 || v >= line[n - 1]));
  }
  const own = (tf: "15m" | "1h" | "4h") => ({ ...applyPresetToSettings(PRESETS[PRESET_FOR[tf]], DEFAULT_SETTINGS) });
  check("each timeframe has its own risk limits", own("1h").opportunities.minStopAtr === 2 && own("15m").opportunities.minStopAtr === 1.5 && own("4h").opportunities.minStopAtr === 1.5);
  const h1 = frame("1h"), h4 = frame("4h");
  const loose = (tf: "1h" | "4h") => ({ ...own(tf), opportunities: { ...own(tf).opportunities, grades: { A: 85, B: 70, C: 0 } } }) as AppSettings;
  const list1 = findOpportunities({ tf: "1h", candles: h1, htf: { "15m": candles, "4h": h4, "1d": htf["1d"] }, settings: loose("1h") }).list;
  const list4 = findOpportunities({ tf: "4h", candles: h4, htf: { "1h": h1, "1d": htf["1d"] }, settings: loose("4h") }).list;
  check("H1 and H4 find their own", list1.length > 0 && list4.length > 0, [list1.length, list4.length]);
  check("H1 keeps its wider stop", list1.every((x) => x.stopAtr >= 2 - 1e-9));
  check("each lasts four candles of its own timeframe", list1.every((x) => x.plan.entryExpiresMs - x.plan.confirmedMs === 4 * TF_MS["1h"]) && list4.every((x) => x.plan.entryExpiresMs - x.plan.confirmedMs === 4 * TF_MS["4h"]));
  // The finer candles that time an entry may not come from after the decision either.
  let same = true, read = 0;
  for (const [tf, own1, list, lower] of [["1h", h1, list1, candles], ["4h", h4, list4, h1]] as const) for (const x of list.slice(-25)) {
    const at = own1[x.index].closeTimeMs, upTo = (c: CandleLike[]) => c.filter((b) => b.closeTimeMs <= at);
    const frames: Frames = tf === "1h" ? { "15m": upTo(lower), "4h": upTo(h4), "1d": upTo(htf["1d"]!) } : { "1h": upTo(lower), "1d": upTo(htf["1d"]!) };
    const again = findOpportunities({ tf, candles: own1.slice(0, x.index + 1), htf: frames, settings: loose(tf) }).list.at(-1);
    if ([...x.supports, ...x.against].some((n) => n === (tf === "1h" ? "15m structure" : "1h structure"))) read++;
    same &&= again?.index === x.index && again.score === x.score;
  }
  check("H1 and H4 give the same answer without any later candle, the finer ones included", same);
  check("and the finer timeframe was really read", read > 0, read);
}

console.log("7. Ranking, filters and order");
{
  type R = Parameters<typeof choose>[0][number];
  const row = (id: string, patch: Partial<R> = {}) => ({ id, tf: "15m", symbol: "ETHUSDT", exchange: "OKX", direction: "LONG", grade: "B", score: 72, status: "READY", used: 0, lean: 0, rankScore: 72, at: 1, netRr: 2, strategies: ["TREND"], near: [], ...patch }) as unknown as R;
  const ids = (list: Array<{ id: string }>) => list.map((x) => x.id).join("");
  const p = { score: 80, status: "READY" as const, used: 0, lean: 0 };
  check("a ranking does not know the timeframe", rankScore({ ...p, tf: "15m" } as never) === rankScore({ ...p, tf: "4h" } as never));
  check("one whose time runs out sinks", rankScore({ ...p, used: 1 }) === 80 - AGE_POINTS && rankScore({ ...p, used: 0.5 }) === 80 - AGE_POINTS / 2);
  check("one no closed candle confirmed ranks lower", rankScore({ ...p, status: "WATCHING" }) < rankScore(p));
  const n = (tf: Timeframe, direction: Direction) => ({ tf, direction, grade: "A" as const });
  check("other timeframes count on M15 and H1 only, and not when divided", leaning({ tf: "15m", direction: "LONG" }, [n("4h", "LONG")]) === 1 && leaning({ tf: "1h", direction: "LONG" }, [n("4h", "SHORT")]) === -1 && leaning({ tf: "4h", direction: "LONG" }, [n("1h", "SHORT")]) === 0 && leaning({ tf: "15m", direction: "LONG" }, [n("1h", "LONG"), n("4h", "SHORT")]) === 0 && rankScore({ ...p, lean: 1 }) === 80 + AGREEMENT_POINTS);
  const rows = [
    row("a", { tf: "4h", rankScore: 60, score: 60, grade: "C", at: 5, netRr: 1 }), row("b", { rankScore: 90, score: 88, grade: "A", at: 2, netRr: 2 }),
    row("c", { tf: "1h", rankScore: 75, score: 92, grade: "A", at: 9, netRr: 5, direction: "SHORT" }), row("d", { status: "TRIGGERED", rankScore: 99, score: 99, at: 10, netRr: 9 }), row("e", { status: "EXPIRED", rankScore: 99, score: 99, at: 11, netRr: 9 }),
  ];
  const by = (sort: (typeof SORTS)[number]) => ids(choose(rows, NO_FILTER, sort));
  check("ranking: still open to enter, then entered, then ended, whatever the timeframe", by("RANK") === "bcade" && ids([...rows].sort(byRank)) === "bcade", by("RANK"));
  check("highest score, newest and risk/reward", by("SCORE") === "cbade" && by("NEWEST") === "cabde" && by("RR") === "cbade", [by("SCORE"), by("NEWEST"), by("RR")]);
  check("M15, H1 and H4 first", by("15m")[0] === "b" && by("1h")[0] === "c" && by("4h")[0] === "a" && by("4h").at(-1) === "e", [by("15m"), by("1h"), by("4h")]);
  check("every order keeps every row", SORTS.every((x) => [...rows].sort(sorter(x)).length === rows.length && by(x).length === rows.length));
  const f = (patch: Partial<typeof NO_FILTER>) => ids(choose(rows, { ...NO_FILTER, ...patch }, "RANK"));
  check("filters: timeframe, direction, quality, status", f({ tf: "4h" }) === "a" && f({ side: "SHORT" }) === "c" && f({ grade: "A" }) === "bc" && f({ status: "EXPIRED" }) === "e", [f({ tf: "4h" }), f({ side: "SHORT" }), f({ grade: "A" }), f({ status: "EXPIRED" })]);
  check("a filter never changes the rows themselves", ids(rows) === "abcde");
  const near = neighboursOf([row("x", { tf: "15m" }), row("y", { tf: "4h", direction: "SHORT" }), row("w", { tf: "1h", status: "WATCHING" }), row("z", { tf: "1h", symbol: "BTCUSDT" })]);
  check("what the other timeframes say is of the same pair, and confirmed", near(row("x")).map((x) => x.tf + x.direction).join() === "4hSHORT", near(row("x")));
}

console.log("8. Between two closed candles");
{
  const g = globalThis as unknown as Record<string, unknown>;
  const h4 = frame("4h"), settings = { ...applyPresetToSettings(PRESETS.swing, DEFAULT_SETTINGS), opportunities: { ...o, grades: { A: 85, B: 70, C: 0 } } } as AppSettings;
  const x = findOpportunities({ tf: "4h", candles: h4, htf: { "1d": htf["1d"] }, settings }).list.find((y) => y.direction === "LONG")!;
  const { plan } = x, start = plan.confirmedMs;
  const bar = (q: number, low: number, high: number) => ({ openMs: start + q * Q, closeMs: start + (q + 1) * Q, open: high, high, low, close: high });
  const kept = { ...x, state: newTrade(), symbol: "ETHUSDT", exchange: "OKX", tf: "4h" as const, id: "h4", readTo: start };
  const far = plan.zoneHigh + (plan.zoneHigh - plan.stop) * 0.2;
  const v = (bars: ReturnType<typeof bar>[]) => view(kept, 0.19, start + 4 * Q, { price: far, bars });
  check("an H4 entry touched inside its candle is seen the same quarter", v([bar(0, plan.zoneLow, far)]).status === "TRIGGERED" && v([bar(0, far, far)]).status === "READY", [v([bar(0, plan.zoneLow, far)]).status, v([bar(0, far, far)]).status]);
  check("and so is its stop, though the price has come back", v([bar(0, plan.zoneLow, far), bar(1, plan.stop * 0.99, far), bar(2, far, far)]).r !== null);
  // Quarters held in memory, with a hole in them: what lies behind the hole is not known to follow.
  g.__candleCache ??= new Map();
  check("without any candles nothing is made up", barsSince({ symbol: "NONEUSDT", exchange: "OKX", readTo: start }, start + 4 * Q).length === 0);
}

console.log("9. Bad data gives nothing");
{
  const now = Date.now();
  const last = Math.floor((now - 3000) / Q) * Q - Q;
  const g = globalThis as unknown as Record<string, unknown>;
  const provider = { id: "OKX", exchange: "OKX", getKlines: async () => { throw new Error("no network"); } };
  g.__registryState = { active: provider, activeStatus: "CONNECTED", primary: provider, reports: [], failover: false, primaryUpSince: null, drops: [], checkedAt: now + 3_600_000 };
  const cache = (g.__candleCache ??= new Map()) as Map<string, unknown>;
  const step: Record<string, number> = { "15m": Q, "1h": 4 * Q, "4h": 16 * Q, "1d": 96 * Q };
  /** The recorded candles moved to end now. */
  const fill = (symbol: string, damage: (tf: string, c: CandleLike[]) => CandleLike[]) => {
    for (const tf of ["15m", "1h", "4h", "1d"]) {
      const src = (tf === "15m" ? candles : htf[tf as Timeframe]!).slice(-499);
      const end = tf === "15m" ? last : Math.floor((now - 3000) / step[tf]) * step[tf] - step[tf];
      const list = src.map((c, i) => { const t = end - (src.length - 1 - i) * step[tf]; return { ...c, openTimeMs: t, closeTimeMs: t + step[tf] - 1 }; });
      cache.set(`OKX:${symbol}:${tf}:499`, { candles: damage(tf, list), fetchedAt: now, provider: "OKX" });
    }
  };
  const feed = () => g.__opportunities as { list: Array<{ symbol: string }>; unread: number; onHold: number; pairs: number };
  const row = (symbol: string, hold: string | null = null, exchange = "OKX") => ({ symbol, exchange, hold });
  fill("GOODUSDT", (_, c) => c);
  fill("HOLEUSDT", (tf, c) => (tf === "15m" ? c.filter((_, i) => i !== 300) : c));
  fill("HIGHUSDT", (tf, c) => (tf === "4h" ? c.filter((_, i) => i !== 300) : c));
  fill("HOLDUSDT", (_, c) => c);
  await renewRecent([row("GOODUSDT"), row("HOLEUSDT"), row("HIGHUSDT"), row("HOLDUSDT", "Spread")], rulesOf(all), now);
  const found = new Set(feed().list.map((x) => x.symbol));
  check("complete candles give opportunities", found.has("GOODUSDT"), feed());
  check("a hole in the 15m candles gives none", !found.has("HOLEUSDT"));
  check("a hole in a higher timeframe gives none", !found.has("HIGHUSDT"));
  check("both are reported as not read", feed().unread === 2, feed().unread);
  check("a pair on hold gives none and is counted", !found.has("HOLDUSDT") && feed().onHold === 1);
  await renewRecent([row("GOODUSDT", null, "BYBIT")], rulesOf(all), now);
  check("candles of another exchange than the pair's give none", feed().list.length === 0 && feed().unread === 1, feed().unread);
}

console.log("10. Settings");
{
  const good = sanitizeSettingsPatch({ opportunities: { ...o, grades: { A: 80, B: 65, C: 50 }, breakoutBars: 40, breakoutVolume: 2, validityCandles: 6, strategies: { ...o.strategies, TREND: false }, maxCostShare: 9 } });
  const p = good.patch.opportunities;
  check("grades, validity and strategies can be changed", good.rejected.length === 0 && p?.grades.A === 80 && p.validityCandles === 6 && p.strategies.TREND === false && p.strategies.BREAKOUT === o.strategies.BREAKOUT);
  check("the breakout window and volume can be changed, and nonsense is held back", p?.breakoutBars === 40 && p.breakoutVolume === 2 && (sanitizeSettingsPatch({ opportunities: { breakoutBars: -5 } }).patch.opportunities?.breakoutBars ?? 5) >= 5);
  const old = (A: number, B: number, C: number) => regrade({ ...DEFAULT_SETTINGS, opportunities: { ...o, grades: { A, B, C } } } as AppSettings).opportunities.grades;
  check("grades nobody had changed move to the new scale", old(75, 66, 58).A === 85 && old(75, 66, 58).C === 55);
  check("grades an operator chose stay", old(80, 66, 58).A === 80 && old(80, 66, 58).C === 58);
  check("costs keep a ceiling", (p?.maxCostShare ?? 9) <= 0.3);
  check("weights that do not add up are refused", sanitizeSettingsPatch({ opportunities: { weights: { ...o.weights, htf: 90 } } }).rejected.length === 1);
  check("grades in the wrong order are refused", sanitizeSettingsPatch({ opportunities: { grades: { A: 50, B: 60, C: 40 } } }).rejected.length === 1);
}

console.log("11. The page");
{
  const now = run.list[0].plan.confirmedMs + 60_000;
  const base = view({ ...run.list[0], state: newTrade(), symbol: "ETHUSDT", exchange: "OKX", tf: "15m", id: "a", readTo: now }, 0.19, now, { price: null });
  const r = { ...base, rank: 1, near: [], lean: 0 as const, rankScore: base.score, confirmed: false };
  const h4 = { ...r, id: "h4", tf: "4h" as const, symbol: "BTCUSDT", direction: "SHORT" as const, rank: 2, near: [{ tf: "15m" as const, direction: "LONG" as const, grade: "B" as const }] };
  const none = (["A", "B", "C"] as const).map((grade) => ({ grade, found: 0, closed: 0, up: 0, averageR: null }));
  const data = { enabled: true, at: now, ready: true, readAt: now, marketAt: now - 4000, pairs: 150, onHold: 3, unread: 1, grades: o.grades, frames: SIGNAL_TIMEFRAMES, rows: [r, h4, { ...r, id: "b", rank: null, status: "CLOSED" as const, r: -1.1, outcome: "STOP_LOSS_HIT" as const }], ended: 1, tally: SIGNAL_TIMEFRAMES.map((tf) => ({ tf, hours: WINDOW_HOURS[tf]!, grades: none })) };
  const show = (lang: "ms" | "en", d: object | null) => renderToStaticMarkup(createElement(OpportunityList, { lang, error: null, data: d as never }));
  const ms = show("ms", data), en = show("en", data);
  check("M15 and H4 stand in one list with grade, status and entry", ms.includes("ETH") && ms.includes("BTC") && ms.includes("Sedia") && ms.includes("Masuk pada") && en.includes("Enter at"));
  check("the summary counts what is active, by side and grade", /Isyarat aktif<\/dt><dd[^>]*>2</.test(ms) && /Long<\/dt><dd[^>]*>1</.test(ms) && /Short<\/dt><dd[^>]*>1</.test(ms) && /Pair dipantau<\/dt><dd[^>]*>150</.test(ms));
  check("ALL, M15, H1 and H4 can be chosen, and ALL is the start", /aria-pressed="true">SEMUA/.test(ms) && ["M15", "H1", "H4"].every((x) => ms.includes(`aria-pressed="false">${x}`)));
  check("intelligent ranking is the first order", /<option value="RANK" selected="">Intelligent ranking/.test(en));
  check("the test result is always beside the list", ms.includes("Belum terbukti untung") && ms.includes("50,009") && show("en", null).includes("Not proven to make money"));
  check("before the first reading it says so and shows no rows", show("ms", { ...data, ready: false }).includes("baru bangun") && !show("ms", { ...data, ready: false }).includes("signal-card"));
  check("market data that stopped is said out loud", show("en", { ...data, marketAt: now - 600_000 }).includes("may no longer hold") && !en.includes("may no longer hold"));
  check("a high score that is not grade A says why", reasons({ ...r, score: 90, grade: "B" } as never, "en", 85).some((x) => x.includes("stays at grade B")) && !reasons({ ...r, score: 90, grade: "A" } as never, "en", 85).some((x) => x.includes("stays at")));
  check("the reasons are read from the card", reasons(h4 as never, "en", 85).some((x) => x.includes("M15 (B)") && x.includes("other way")) && reasons(r as never, "en", 85)[0].includes(`Score ${r.score}`));
}

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
