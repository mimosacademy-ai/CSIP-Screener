/** The order-flow watch: what it may know, what it may change, and how it counts. Run: npm run test:flow */
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
const F = await import("../src/lib/lab/flow");
type FlowBasket = import("../src/lib/lab/flow").FlowBasket;
let passed = 0, failed = 0;
const check = (name: string, ok: boolean, detail?: unknown) => { if (ok) passed++; else { failed++; console.log("  FAIL", name, detail ?? ""); } };
const near = (a: number | null, b: number) => a !== null && Math.abs(a - b) < 1e-9;
const H = 3_600_000, D = Date.UTC(2027, 0, 10);

const candles = (share: number, from = D - 200 * H, to = D + 200 * H) => { const o = []; for (let t = from; t < to; t += H) o.push({ openTimeMs: t, open: 100, close: 101, turnover: 10, takerBuy: 10 * share }); return o; };
const names = Array.from({ length: 40 }, (_, i) => `P${String(i).padStart(2, "0")}USDT`);
const series = new Map(names.map((n, i) => [n, F.seriesOf(candles(0.3 + i / 100))]));

const legs = F.pickBasket(series, names, D);
check("ten a side, the most bought long and the most sold short", legs.length === 20 && legs[0].symbol === "P39USDT" && legs[0].side === 1 && legs[19].symbol === "P00USDT" && legs[19].side === -1, legs);
check("too few pairs give no basket", F.pickBasket(series, names.slice(0, 29), D).length === 0);
const before = F.takerShare(F.seriesOf(candles(0.6)), D);
check("nothing after the decision changes the pick", near(before, 0.2) && F.takerShare(F.seriesOf(candles(0.6).map((c) => (c.openTimeMs >= D ? { ...c, takerBuy: 0 } : c))), D) === before);
check("a week with holes is not ranked", F.takerShare(F.seriesOf(candles(0.6).filter((c, i) => i % 3 !== 0 || c.openTimeMs === D - H || c.openTimeMs === D - 169 * H)), D) === null);
check("a pair without its last candle is not ranked", F.takerShare(F.seriesOf(candles(0.6, D - 200 * H, D - H)), D) === null);

const at = (over: Record<number, number>) => F.seriesOf(candles(0.5).map((c) => (over[c.openTimeMs] ? { ...c, open: over[c.openTimeMs] } : c)));
const leg = (side: 1 | -1) => ({ symbol: "X", side, taker: 0, entry: null, exit: null, funding: null }) as FlowBasket["legs"][number];
const s = at({ [F.entryMs(D)]: 50, [F.exitMs(D)]: 60 });
const a = leg(-1);
F.priceLeg(a, s, D, F.entryMs(D) + H);
check("the entry is one hour after the decision, the exit stays open", a.entry === 50 && a.exit === null);
F.priceLeg(a, s, D, F.exitMs(D) + H);
check("the exit is the open a week later", a.exit === 60);
F.priceLeg(a, at({ [F.entryMs(D)]: 1, [F.exitMs(D)]: 1 }), D, F.exitMs(D) + H);
check("known prices are never rewritten", a.entry === 50 && a.exit === 60);
check("no final result before funding is known", F.legResult(a, true) === null && near(F.legResult(a, false), -20.18));
a.funding = 0.01;
check("a short receives the funding a long pays", near(F.legResult(a, true), -19.18));
const gone = leg(1);
F.priceLeg(gone, F.seriesOf(candles(0.5, D - 200 * H, D + 20 * H)), D, F.exitMs(D) + 80 * H);
check("a pair that stopped trading leaves at its last close", gone.exit === 101);

const basket = (day: number, move: number, funding: number | null = 0): FlowBasket => ({ dayMs: D + day * 24 * H, recordedAt: "", legs: [1, -1].map((side) => ({ symbol: "X", side: side as 1 | -1, taker: 0, entry: 100, exit: 100 + side * move, funding })) });
const year = (move: (i: number) => number) => Array.from({ length: 364 }, (_, i) => basket(i, move(i)));
check("an unfinished basket is not counted by its finished half", F.summarise([basket(0, 1), { ...basket(1, 1), legs: [basket(1, 1).legs[0], { ...basket(1, 1).legs[1], exit: null }] }], true).closed === 1);
check("a year of gains is confirmed, a year of losses is not", F.verdict(F.summarise(year(() => 1), true)) === "CONFIRMED" && F.verdict(F.summarise(year(() => 0), true)) === "NOT_CONFIRMED");
check("gains that come and go are not confirmed", F.verdict(F.summarise(year((i) => (Math.floor(i / 28) % 2 ? 5 : -4.5)), true)) === "NOT_CONFIRMED");
check("nothing is decided early", F.verdict(F.summarise(year(() => 1).slice(0, 363), true)) === "WATCHING" && F.verdict(F.summarise(year(() => 1).map((b) => ({ ...b, legs: b.legs.map((l) => ({ ...l, funding: null })) })), true)) === "WATCHING");
check("the summary never sounds like advice", F.report({ rule: "", updatedAt: "2027-01-10T00:00:00Z", baskets: [basket(0, 1)] }).includes("bukan cadangan trade"));
check("a record of another rule is refused", await (async () => { const d = mkdtempSync(`${tmpdir()}/flow-`); writeFileSync(`${d}/flow.json`, JSON.stringify({ rule: "other", updatedAt: "", baskets: [] })); try { await F.watchFlow(d, d); return false; } catch (e) { return (e as Error).message.includes("rule changed"); } })());
check("a damaged file is refused", (() => { try { F.parseFlow("1,0,1,1,1,1,2,1,1,1,1\n"); return false; } catch { return true; } })());
console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
