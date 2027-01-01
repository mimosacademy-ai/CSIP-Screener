/**
 * The record of all signals: what is stored, what may change, and the figures the Performance page shows.
 * The signals are made up, so it only runs on a database whose name ends in "_test".
 * Run: DATABASE_URL=postgresql://.../confluence_test npm run test:ledger
 */
import "./env.mts";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { eq, sql } from "drizzle-orm";

import { assertTestDatabase } from "./test-db-guard.mts";
assertTestDatabase();
const { db } = await import("../src/db");
const { paperTrades, signalLedger, signals } = await import("../src/db/schema");
const { DEFAULT_SETTINGS } = await import("../src/lib/config");
const { forgetAnswers } = await import("../src/lib/answers");
const { follow, ledgerId, recordFound } = await import("../src/lib/engine/ledger");
const { deepestFall, readFilter, signalResults, statsOf } = await import("../src/lib/engine/signalResults");
const { newTrade, roundTripCostPct, stepTrade } = await import("../src/lib/engine/trade");
const { AllSignals } = await import("../src/components/AllSignalsView");
const { Performance } = await import("../src/components/PerformanceView");
type Found = import("../src/lib/engine/ledger").Found;
type TradeState = import("../src/lib/engine/trade").TradeState;

let passed = 0, failed = 0;
function check(label: string, ok: boolean, detail: unknown = "") {
  if (ok) passed++;
  else failed++;
  console.log(`${ok ? "  ok  " : " FAIL "} ${label}${ok || detail === "" ? "" : ` -> ${JSON.stringify(detail)}`}`);
}
await db.execute(sql`truncate signals, signal_ledger restart identity cascade`);

const Q = 900_000;
const now = Math.floor(Date.now() / Q) * Q + 60_000;
const start = now - 60_000 - 8 * Q;
const plan = { direction: "LONG" as const, entry: 100, zoneLow: 99.9, zoneHigh: 100.1, stop: 99, tp: [101, 102, 103] as [number, number, number], confirmedMs: start, entryExpiresMs: start + 4 * Q, maxHoldMs: 96 * Q };
const bar = (q: number, low: number, high: number, open = 100) => ({ openTimeMs: start + q * Q, closeTimeMs: start + (q + 1) * Q - 1, open, high, low, close: open, volume: 1 });
const ctx = { exchange: "TEST", costPct: 0.2, version: "v6", limits: DEFAULT_SETTINGS.candlesPerTimeframe, now };
const ended = (r: number, extra: Partial<TradeState> = {}): TradeState => ({ ...newTrade(), phase: "CLOSED", status: r > 0 ? "TP3_HIT" : "STOP_LOSS_HIT", fill: 100, filledMs: start, tpHit: r > 0 ? 3 : 0, exit: 100, closedMs: start + 3 * Q, r, ...extra });
const f = (symbol: string, state: TradeState, extra: Partial<Found> = {}): Found => ({ symbol, exchange: "TEST", tf: "15m", direction: "LONG", grade: "A", score: 88, strategy: "BREAKOUT", plan, state, readTo: start + 4 * Q, inWindow: true, ...extra });
const get = async (x: Found) => (await db.select().from(signalLedger).where(eq(signalLedger.id, ledgerId(x))))[0];
const memory = () => { delete (globalThis as { __ledger?: unknown }).__ledger; };
/** Candles the server already holds, so that nothing is asked of an exchange. */
const g = globalThis as unknown as Record<string, unknown>;
const provider = { id: "TEST", exchange: "TEST", getKlines: async () => { throw new Error("no network"); } };
g.__registryState = { active: provider, activeStatus: "CONNECTED", primary: provider, reports: [], failover: false, primaryUpSince: null, drops: [], checkedAt: now + 3_600_000 };

console.log("What is stored");
{
  const open = f("AAAUSDT", { ...newTrade(), phase: "OPEN", status: "ACTIVE", fill: 100, filledMs: start });
  await recordFound([open, f("OLDUSDT", ended(1), { inWindow: false })], ctx);
  check("a running signal is stored without a result", (await get(open))?.r === null && (await get(open)).closedAt === null);
  check("one too old for the board does not start a row", !(await get(f("OLDUSDT", ended(1)))));
  await recordFound([{ ...open, state: ended(1.4), inWindow: false }], ctx);
  check("but it may finish a row that is there", (await get(open)).r === 1.4 && (await get(open)).closedAt !== null);
  memory();
  await recordFound([{ ...open, state: ended(-1) }], ctx);
  check("an ended result is never changed, not even after a restart", (await get(open)).r === 1.4);
  const b = f("BBBUSDT", newTrade());
  await recordFound([b], ctx);
  await recordFound([{ ...b, exchange: "OTHER", state: ended(-1) }], { ...ctx, exchange: "OTHER" });
  check("prices of another exchange do not end it, and it is not counted twice", (await get(b)).r === null && (await db.$count(signalLedger)) === 2);
  check("one written long after its candle is marked late", (await get(b)).late === true);
  const fresh = f("NEWUSDT", newTrade(), { plan: { ...plan, confirmedMs: now - 60_000, entryExpiresMs: now + 4 * Q } });
  await recordFound([fresh], ctx);
  check("one written at once is not", (await get(fresh)).late === false);
}

console.log("One signal at a time on a chart and side");
{
  const at = (q: number, state: TradeState, extra: Partial<Found> = {}) => f("ONEUSDT", state, { plan: { ...plan, confirmedMs: start + q * Q, entryExpiresMs: start + (q + 4) * Q }, ...extra });
  const running = { ...newTrade(), phase: "OPEN", status: "ACTIVE", fill: 100, filledMs: start } as TradeState;
  const count = () => db.$count(signalLedger, eq(signalLedger.symbol, "ONEUSDT"));
  const first = at(2, running);
  await recordFound([first], ctx);
  memory();
  await recordFound([first, at(0, running), at(4, newTrade()), at(5, running, { exchange: "OTHER" })], ctx);
  check("one worked out again over a running one is not recorded, before it or after it", (await count()) === 1, await count());
  await recordFound([first, at(0, ended(1, { closedMs: start + Q })), at(4, newTrade(), { direction: "SHORT" })], ctx);
  check("one that ended before it began is, and so is the other side", (await count()) === 3, await count());
  await recordFound([{ ...first, state: ended(1, { closedMs: start + 3 * Q }) }, at(4, newTrade())], ctx);
  check("and the next one once it has ended", (await count()) === 4, await count());
  memory();
  await recordFound([at(1, ended(-1, { closedMs: start + 2.5 * Q }))], ctx);
  check("nor is one put over a signal that has ended since", (await count()) === 4, await count());
}

console.log("Pairs that left the list");
{
  const candles = [bar(4, 99.95, 100.05), bar(5, 99.9, 100.4), bar(6, 98.5, 100.2), bar(7, 100, 100)];
  const live = candles.reduce((a, c) => stepTrade(plan, a, { openMs: c.openTimeMs, closeMs: c.closeTimeMs, open: c.open, high: c.high, low: c.low, close: c.close }, 0.2), { ...newTrade(), phase: "OPEN", status: "ACTIVE", fill: 100, filledMs: start } as TradeState);
  const st = { ...newTrade(), phase: "OPEN", status: "ACTIVE", fill: 100, filledMs: start } as TradeState;
  const gone = f("GONEUSDT", st);
  await recordFound([gone], ctx);
  (g.__candleCache ??= new Map()) as Map<string, unknown>;
  (g.__candleCache as Map<string, unknown>).set(`TEST:GONEUSDT:15m:${ctx.limits["15m"]}`, { candles: [bar(3, 90, 110), ...candles], fetchedAt: now, provider: "TEST" });
  await recordFound([f("CCCUSDT", ended(-1.1))], ctx);
  const row = await get(gone);
  check("a signal of such a pair is followed to its stop", row.status === "STOP_LOSS_HIT" && row.r === live.r && (row.r as number) < -1, [row.status, row.r, live.r]);
  check("candles already counted are not counted again, and a hole is refused", follow(plan, st, start + 4 * Q, [bar(5, 98, 100)], 0.2) === null && follow(plan, st, start + 4 * Q, [bar(3, 90, 110)], 0.2)?.state.phase === "OPEN");
}

console.log("After a change of exchange");
{
  const { followElsewhere } = await import("../src/lib/engine/ledger");
  const { providerById } = await import("../src/lib/providers/registry");
  const okx = providerById("OKX")!, bybit = providerById("BYBIT")!, asked: string[] = [];
  const real = [okx.getKlines, bybit.getKlines];
  okx.getKlines = async (a) => { asked.push(`${a.symbol}:${a.tf}`); return [bar(4, 99.95, 100.05), bar(5, 99.9, 100.4), bar(6, 98.5, 100.2), bar(7, 100, 100), { ...bar(8, 50, 150), closeTimeMs: now + Q }] as never; };
  bybit.getKlines = async () => { asked.push("BYBIT"); throw new Error("banned"); };
  const st = { ...newTrade(), phase: "OPEN", status: "ACTIVE", fill: 100, filledMs: start } as TradeState;
  const moved = f("MOVEUSDT", st, { exchange: "OKX" });
  await recordFound([moved], { ...ctx, exchange: "OKX" });
  const stuck = ["K1USDT", "K2USDT", "K3USDT"].map((x) => f(x, st, { exchange: "BYBIT" }));
  await recordFound(stuck, { ...ctx, exchange: "BYBIT" });
  const row = await get(moved), first = [...asked];
  asked.length = 0; memory();
  await recordFound([f("DDDUSDT", ended(1))], ctx);
  check("an open signal is followed to its end on the exchange it came from", row.status === "STOP_LOSS_HIT" && row.r !== null && row.r < -1 && first.includes("MOVEUSDT:15m"), [row.status, row.r, first]);
  check("one that does not answer is asked twice, then left alone", asked.filter((x) => x === "BYBIT").length === 2 && (await get(stuck[0])).closedAt === null, asked);
  asked.length = 0;
  const tried = new Map(await Promise.all(stuck.map(async (x) => [ledgerId(x), now] as const)));
  await followElsewhere("TEST", tried, now + 60_000);
  check("nor is the same chart asked again within the hour", !asked.includes("BYBIT"), asked);
  [okx.getKlines, bybit.getKlines] = real;
  const still = f("STILLUSDT", st);
  await recordFound([still], ctx);
  await recordFound([{ ...still, readTo: still.readTo + 4 * 3_600_000 }], ctx);
  check("one that stands still is written again after some hours", (await get(still)).readTo === still.readTo + 4 * 3_600_000);
}

console.log("Figures");
{
  await db.execute(sql`truncate signals, signal_ledger`);
  memory();
  const list = [
    f("P1USDT", ended(1.5)), f("P2USDT", ended(-1.1)), f("P3USDT", ended(-1.1), { grade: "B" }), f("P4USDT", ended(-0.1, { tpHit: 1, status: "CLOSED_BE" }), { tf: "1h" }),
    f("P5USDT", newTrade()), f("P6USDT", { ...newTrade(), phase: "CLOSED", status: "MISSED_ENTRY", closedMs: start }),
    f("P7USDT", newTrade(), { plan: { ...plan, confirmedMs: now - 40 * 86_400_000, entryExpiresMs: now - 39 * 86_400_000 } }),
  ];
  // P7 stays unread: its candles are not there.
  await recordFound(list, ctx);
  const strict = (id: string, symbol: string) => ({
    signalId: id, symbol, exchange: "TEST", direction: "LONG", entryTf: "15m", candleOpenTimeMs: start - Q, confirmedAt: new Date(start), triggerPrice: 100, entryZoneLow: 99.9, entryZoneHigh: 100.1, stopLoss: 99, invalidationLevel: 99,
    tp1: 101, tp2: 102, tp3: 103, rrTp1: 1, rrTp2: 2, rrTp3: 3, riskPerUnit: 1, indicators: {}, scoreBreakdown: {}, gates: [], reasons: [], mtf: {}, status: "STOP_LOSS_HIT", entryStatus: "STOP_LOSS_HIT", exitAt: new Date(start + Q), realizedR: -1.2,
  });
  await db.insert(signals).values([strict("S1", "P2USDT"), strict("S2", "ZZZUSDT")]);
  forgetAnswers();
  const all = await signalResults({ tf: null, days: 0 });
  const t = all.total;
  check("found, ended, waiting, never entered and unknown add up", t.found === 8 && t.ended === 5 && t.running === 1 && t.unfilled === 1 && t.unknown === 1, t);
  check("a signal in both lists is counted once, as the published one", all.groups.grade.find((x) => x.key === "STRICT")?.ended === 2 && all.groups.pair.find((x) => x.key === "P2USDT")?.sumR === -1.2, all.groups.grade);
  check("the win rate counts only ended ones, after costs", t.wins === 1 && t.winRate === 0.2 && t.tp1 === 2, t);
  check("average and profit factor", Math.abs((t.averageR as number) - (1.5 - 1.2 - 1.1 - 0.1 - 1.2) / 5) < 1e-9 && Math.abs((t.profitFactor as number) - 1.5 / 3.6) < 1e-9, t);
  check("at the break-even rate wins and losses cancel out", Math.abs((t.breakEven as number) * 1.5 - (1 - (t.breakEven as number)) * 0.9) < 1e-9, t.breakEven);
  check("a timeframe narrows everything", (await signalResults({ tf: "1h", days: 0 })).total.found === 1);
  check("so does a period", (await signalResults({ tf: null, days: 7 })).total.found === 7);
  check("the curve and the list end at the same total", Math.abs(all.daily.reduce((a, d) => a + d.r, 0) - t.sumR) < 1e-9 && all.recent.length === 5);
  check("the deepest fall is from the peak", deepestFall([2, -1, -2, 4]) === 3 && deepestFall([]) === 0);
  check("unknown filters mean everything", JSON.stringify(readFilter(new URLSearchParams("tf=5m&days=3"))) === '{"tf":null,"days":0}' && readFilter(new URLSearchParams("tf=4h&days=30")).days === 30);
  check("nothing recorded gives no numbers", statsOf([]).winRate === null && statsOf([]).profitFactor === null && statsOf([]).breakEven === null);

  console.log("The paper account that takes every signal");
  const { allSignalsAccount, openMoney, RISK_USD, START_EQUITY } = await import("../src/lib/engine/allSignals");
  const running = { ...newTrade(), phase: "OPEN", status: "ACTIVE", fill: 100, filledMs: start } as TradeState;
  await recordFound([f("P8USDT", running), f("P9USDT", { ...running, filledMs: now - 40 * 86_400_000 }, { plan: { ...plan, confirmedMs: now - 40 * 86_400_000, entryExpiresMs: now - 39 * 86_400_000 } })], ctx);
  forgetAnswers();
  const paper = await allSignalsAccount({ tf: null, days: 0 });
  // Entry 100, stop 99 and costs of 0.2%: a stop costs 1.2 a coin, so 10 USD buys 10 / 1.2 coins, and 1R is that many dollars.
  const near = (x: number, y: number) => Math.abs(x - y) < 1e-6;
  const strictUnit = RISK_USD / (1 + roundTripCostPct(DEFAULT_SETTINGS)), unit = RISK_USD / 1.2;
  const ledgerR = t.sumR + 2.4;
  check("every ended trade counts once, in dollars", paper.settled.trades === t.ended && near(paper.settled.net, ledgerR * unit - 2.4 * strictUnit), [paper.settled, ledgerR, unit]);
  check("the balance is the start plus that", near(paper.balance, START_EQUITY + paper.settled.net));
  check("the curve and the groups end at the same total", near(paper.curve.reduce((a, c) => a + c.net, 0), paper.settled.net) && Object.values(paper.parts).every((l) => near(l.reduce((a, x) => a + x.net, 0), paper.settled.net) && l.reduce((a, x) => a + x.trades, 0) === t.ended));
  check("one that never entered is not a trade, one whose end is unknown is not open", paper.open.count === 1 && paper.openTrades[0].symbol === "P8USDT", paper.open);
  check("without a live price an open trade has no value", paper.open.priced === 0 && paper.open.net === 0 && paper.equity === paper.balance);
  check("trades open at the same time are added up", paper.peakOpen === 6 && near(paper.peakLeverage, paper.peakNotional / START_EQUITY), paper.peakOpen);
  check("a stop, costs included, loses exactly the risk", near(openMoney(plan, running, 0.2, 99, now) as number, -RISK_USD));
  check("an open trade is worth its price less costs", near(openMoney(plan, running, 0.2, 100.5, now) as number, 0.3 * unit), openMoney(plan, running, 0.2, 100.5, now));
  check("half sold at TP1 stays earned", near(openMoney({ ...plan, trail: 3 }, { ...running, tpHit: 1, status: "TP1_HIT", mfe: 1 }, 0.2, 100.5, now) as number, (0.5 + 0.25 - 0.2) * unit));
  check("a filter narrows it", (await allSignalsAccount({ tf: "4h", days: 7 })).settled.trades === (await signalResults({ tf: "4h", days: 7 })).total.ended);
  const account = (lang: "ms" | "en", data: unknown) => renderToStaticMarkup(createElement(AllSignals, { data: data as never, error: null, lang, tf: "", days: 0, onTf: () => {}, onDays: () => {} }));
  check("the page says what was lost and that it is a simulation", account("ms", paper).includes(`Rugi $${Math.round(-paper.settled.net)} daripada 5 dagangan simulasi`) && account("en", paper).includes("no real orders"));
  check("asking for it writes nothing", (await db.$count(paperTrades)) === 0);

  const show = (lang: "ms" | "en", data: unknown) => renderToStaticMarkup(createElement(Performance, { data: data as never, error: null, lang, tf: "", days: 0, onTf: () => {}, onDays: () => {} }));
  const ms = show("ms", JSON.parse(JSON.stringify(all))), en = show("en", JSON.parse(JSON.stringify(all)));
  check("the page leads with the win rate of all signals", ms.includes("Win rate 20% daripada 5 signal yang selesai") && en.includes("Win rate 20% over 5 ended signals"));
  check("and says plainly that they lost, and that they are few", ms.includes("Setakat ini rugi") && ms.includes("Baru 5 signal selesai"));
  check("the paper account is gone from it", !/USDT account|Paper trading|equity/i.test(en));
  await db.execute(sql`truncate signals, signal_ledger`);
  forgetAnswers();
  check("an empty record is said to be empty", show("ms", JSON.parse(JSON.stringify(await signalResults({ tf: null, days: 0 })))).includes("Belum ada signal yang selesai"));
}

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
