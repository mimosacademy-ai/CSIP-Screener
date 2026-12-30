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

const { DEFAULT_SETTINGS, OPPORTUNITY_STRATEGIES, PRESETS, TF_MS } = await import("../src/lib/config");
const { applyPresetToSettings } = await import("../src/lib/engine/presets");
const { buildSeries } = await import("../src/lib/engine/confluence");
const { assess, detect, findOpportunities, gradeOf } = await import("../src/lib/engine/opportunity");
const { byQuality, readOpportunities, statusOf, view } = await import("../src/lib/engine/opportunityFeed");
const { newTrade } = await import("../src/lib/engine/trade");
const { sanitizeSettingsPatch } = await import("../src/lib/settings-validator");
const { renewRecent } = await import("../src/lib/engine/recent");
const { OpportunityList } = await import("../src/components/Opportunities");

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
const all = { ...s, opportunities: { ...o, grades: { A: 75, B: 60, C: 0 }, maxCostShare: 0.15 } } as AppSettings;

console.log("1. Detection");
const series = buildSeries(candles, s);
const run = findOpportunities({ tf: "15m", candles, htf, settings: all });
const mirror = findOpportunities({ tf: "15m", candles: flip(candles, K), htf: flipped, settings: all });
{
  const seen = { LONG: new Set<string>(), SHORT: new Set<string>() };
  for (const d of ["LONG", "SHORT"] as const) for (const c of [candles, frame("15m", btc), frame("1h"), frame("1h", btc)]) for (const list of [c, flip(c, K)]) for (let i = 210, set = buildSeries(list, s); i < list.length; i++) for (const x of detect(set, i, d, s)) seen[d].add(x);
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
  const normal = [candles, frame("15m", btc), frame("1h"), frame("1h", btc)].flatMap((c, i) => findOpportunities({ tf: i < 2 ? "15m" : "1h", candles: c, htf: {}, settings: { ...s, opportunities: { ...o, grades: { A: 75, B: 66, C: 0 } } } as AppSettings }).list);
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
    check("higher timeframes move the score by their weight and refuse nothing", agree.score - oppose.score === o.weights.htf && none.score > oppose.score && none.score < agree.score, [agree.score, none.score, oppose.score]);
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
  const k = (grade: "A" | "B" | "C", status: "READY" | "TRIGGERED" | "CLOSED", a: number) => ({ grade, status, score: 60, at: a });
  check("order: not entered yet, entered, ended; then grade, then newest", [k("A", "CLOSED", 9), k("A", "TRIGGERED", 7), k("C", "READY", 8), k("B", "READY", 1), k("B", "READY", 5)].sort(byQuality).map((r) => `${r.grade}${r.at}`).join() === "B5,B1,C8,A7,A9");
  const now = candles.at(-1)!.closeTimeMs + 1;
  const kept = readOpportunities({ symbol: "ETHUSDT", exchange: "OKX" }, "15m", candles, htf, all, now);
  check("only the last 24 hours, and each id once", kept.length > 0 && kept.every((r) => r.plan.confirmedMs >= now - 86_400_000 || r.state?.phase === "OPEN") && new Set(kept.map((r) => r.id)).size === kept.length, kept.length);
}

console.log("6. Bad data gives nothing");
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
  await renewRecent([row("GOODUSDT"), row("HOLEUSDT"), row("HIGHUSDT"), row("HOLDUSDT", "Spread")], ["15m"], all, now);
  const found = new Set(feed().list.map((x) => x.symbol));
  check("complete candles give opportunities", found.has("GOODUSDT"), feed());
  check("a hole in the 15m candles gives none", !found.has("HOLEUSDT"));
  check("a hole in a higher timeframe gives none", !found.has("HIGHUSDT"));
  check("both are reported as not read", feed().unread === 2, feed().unread);
  check("a pair on hold gives none and is counted", !found.has("HOLDUSDT") && feed().onHold === 1);
  await renewRecent([row("GOODUSDT", null, "BYBIT")], ["15m"], all, now);
  check("candles of another exchange than the pair's give none", feed().list.length === 0 && feed().unread === 1, feed().unread);
}

console.log("7. Settings");
{
  const good = sanitizeSettingsPatch({ opportunities: { ...o, grades: { A: 80, B: 65, C: 50 }, validityCandles: 6, strategies: { ...o.strategies, TREND: false }, maxCostShare: 9 } });
  const p = good.patch.opportunities;
  check("grades, validity and strategies can be changed", good.rejected.length === 0 && p?.grades.A === 80 && p.validityCandles === 6 && p.strategies.TREND === false && p.strategies.BREAKOUT === o.strategies.BREAKOUT);
  check("costs keep a ceiling", (p?.maxCostShare ?? 9) <= 0.3);
  check("weights that do not add up are refused", sanitizeSettingsPatch({ opportunities: { weights: { ...o.weights, htf: 90 } } }).rejected.length === 1);
  check("grades in the wrong order are refused", sanitizeSettingsPatch({ opportunities: { grades: { A: 50, B: 60, C: 40 } } }).rejected.length === 1);
}

console.log("8. The page");
{
  const now = run.list[0].plan.confirmedMs + 60_000;
  const r = view({ ...run.list[0], state: newTrade(), symbol: "ETHUSDT", exchange: "OKX", tf: "15m", id: "a" }, 0.19, now, { price: null });
  const data = { at: now, hours: 24, ready: true, readAt: now, pairs: 150, onHold: 3, unread: 1, rows: [r, { ...r, id: "b", status: "CLOSED", r: -1.1, outcome: "STOP_LOSS_HIT" }], ended: 1, tally: [{ grade: "A", found: 1, closed: 1, up: 0, averageR: -1.1 }] };
  const show = (lang: "ms" | "en", d: object | null) => renderToStaticMarkup(createElement(OpportunityList, { lang, error: null, data: d as never }));
  const ms = show("ms", data);
  check("an active one is shown with its grade, status and entry", ms.includes("ETH") && ms.includes("Sedia") && ms.includes("Masuk pada"));
  check("an ended one is not mixed in with the active ones", !ms.includes("−1.10R</span>"));
  check("the test result is always beside the list", ms.includes("Dalam ujian") && show("en", null).includes("tested trades"));
  check("before the first reading it says so and shows no rows", show("ms", { ...data, ready: false }).includes("baru bangun"));
}

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
