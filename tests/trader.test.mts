/**
 * The simulated account of Trader Faez: what it takes, what it leaves, and what a trade is worth.
 * The signals are made up, so it only runs on a database whose name ends in "_test".
 * Run: DATABASE_URL=postgresql://.../confluence_test npm run test:trader
 */
import "./env.mts";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { eq, sql } from "drizzle-orm";

const name = new URL(process.env.DATABASE_URL ?? "postgresql://x/none").pathname.slice(1);
if (!name.endsWith("_test")) {
  console.error(`This test only runs on a database whose name ends in "_test". This one is "${name}".`);
  process.exit(1);
}
const { db } = await import("../src/db");
const { paperTrades, signalLedger, traderTrades } = await import("../src/db/schema");
const { DEFAULT_SETTINGS } = await import("../src/lib/config");
const { saveSettings } = await import("../src/lib/settings");
const { sanitizeSettingsPatch } = await import("../src/lib/settings-validator");
const { forgetAnswers } = await import("../src/lib/answers");
const { exportBackup } = await import("../src/lib/engine/backup");
const { choose, refuse, standing, targetCosts } = await import("../src/lib/engine/traderRules");
const { takeSignals, traderAccount } = await import("../src/lib/engine/trader");
const { newTrade } = await import("../src/lib/engine/trade");
const { Trader } = await import("../src/components/TraderView");
type Offer = import("../src/lib/engine/traderRules").Offer;
type TradeState = import("../src/lib/engine/trade").TradeState;

let passed = 0, failed = 0;
function check(label: string, ok: boolean, detail: unknown = "") {
  if (ok) passed++;
  else failed++;
  console.log(`${ok ? "  ok  " : " FAIL "} ${label}${ok || detail === "" ? "" : ` -> ${JSON.stringify(detail)}`}`);
}
const near = (a: number | null | undefined, b: number) => a != null && Math.abs(a - b) < 1e-6;
const rules = { ...DEFAULT_SETTINGS.trader, minTargetCosts: 15 };

console.log("Rules");
{
  const o = (id: string, x: Partial<Offer> = {}): Offer => ({ id, symbol: id, tf: "15m", score: 60, delayMs: 60_000, targetCosts: 20, price: "GOOD", ...x });
  const book = { pairs: [] as string[], dayStart: 10_000, dayNet: 0 };
  check("a good one is taken", refuse(o("A"), book, rules) === null);
  check("a late one is not", refuse(o("A", { delayMs: 10 * 60_000 + 1 }), book, rules) === "LATE" && refuse(o("A", { delayMs: 10 * 60_000 }), book, rules) === null);
  check("nor one with a small target", refuse(o("A", { targetCosts: 14.9 }), book, rules) === "SMALL_TARGET");
  check("nor one without a price, or whose price has gone", refuse(o("A", { price: "NONE" }), book, rules) === "NO_PRICE" && refuse(o("A", { price: "GONE" }), book, rules) === "MOVED");
  check("the day stops at the limit, not before", refuse(o("A"), { ...book, dayNet: -200 }, rules) === "DAY_LIMIT" && refuse(o("A"), { ...book, dayNet: -199.99 }, rules) === null);
  const got = choose([o("P1", { score: 60 }), o("P2", { score: 90 }), o("X2", { symbol: "P2", score: 80 }), o("P3", { score: 70 }), o("P4", { score: 70, tf: "4h" })], { ...book, pairs: ["Q1", "Q2", "Q3"] }, rules);
  check("places go to the highest score, then to the longer timeframe, one for each pair", got.get("P2") === null && got.get("X2") === "SAME_PAIR" && got.get("P4") === null && got.get("P3") === "FULL" && got.get("P1") === "FULL", [...got]);
  const zone = { direction: "LONG" as const, zoneLow: 100, zoneHigh: 101, stop: 95 }, down = { direction: "SHORT" as const, zoneLow: 99, zoneHigh: 100, stop: 105 };
  check("a long waits under its zone, enters inside it and is left beyond it or at its stop", standing(zone, 99).at === null && standing(zone, 99).price === "GOOD" && standing(zone, 100.5).at === 100.5 && standing(zone, 101.1).price === "GONE" && standing(zone, 95).price === "GONE");
  check("a short the other way round", standing(down, 101).price === "GOOD" && standing(down, 101).at === null && standing(down, 99.5).at === 99.5 && standing(down, 98.9).price === "GONE" && standing(down, 105).price === "GONE" && standing(down, null).price === "NONE");
  check("the target is measured in costs", near(targetCosts(100, 102, 0.2), 10) && near(targetCosts(100, 97, 0.2), 15));
  const { patch, rejected } = sanitizeSettingsPatch({ trader: { riskPct: 50, maxOpen: 3.4, dailyLossPct: "x", enabled: false } });
  check("settings keep to their limits", !rejected.length && patch.trader?.riskPct === 2 && patch.trader.maxOpen === 3 && patch.trader.dailyLossPct === 2 && !patch.trader.enabled);
}

const M = 60_000, Q = 15 * M;
const now = Math.floor(Date.now() / Q) * Q + 2 * M;
const confirmed = now - 2 * M;
const hub = (await import("../src/lib/stream/priceHub")) as unknown as { livePrices: () => Map<string, unknown> };
const put = (symbol: string, price: number, provider = "TEST") => hub.livePrices().set(symbol, { symbol, price, provider, updatedAt: Date.now() });
const plan = (x = {}) => ({ direction: "LONG" as const, entry: 100, zoneLow: 100, zoneHigh: 100.5, stop: 96, tp: [104, 108, 112] as [number, number, number], confirmedMs: confirmed, entryExpiresMs: confirmed + 4 * Q, maxHoldMs: 96 * Q, trail: null, ...x });
const signal = (symbol: string, x: Partial<typeof signalLedger.$inferInsert> = {}) => ({
  id: `${symbol}-1`, exchange: "TEST", symbol, tf: "15m", direction: "LONG", grade: "B", score: 70, strategy: "BREAKOUT", strategyVersion: "v6", confirmedAt: new Date(confirmed), plan: plan(), state: newTrade(), readTo: confirmed, costPct: 0.2, status: "WAITING_FOR_ENTRY", recordedAt: new Date(now), ...x,
});
const row = async (id: string) => (await db.select().from(traderTrades).where(eq(traderTrades.id, id)))[0];
const end = (id: string, st: Partial<TradeState>) => db.update(signalLedger).set({ state: { ...newTrade(), phase: "CLOSED", ...st }, closedAt: new Date(now) }).where(eq(signalLedger.id, id));

console.log("The account");
{
  await db.execute(sql`truncate signals, signal_ledger, trader_trades, app_settings restart identity cascade`);
  await saveSettings({ trader: rules });
  put("AUSDT", 99); put("BUSDT", 100.4); put("CUSDT", 102); put("EUSDT", 99); put("FUSDT", 99, "OTHER");
  await db.insert(signalLedger).values([
    signal("AUSDT", { score: 90 }), signal("BUSDT", { score: 80 }), signal("CUSDT"), signal("DUSDT"), signal("FUSDT"),
    signal("EUSDT", { plan: plan({ confirmedMs: now - 20 * M }) }), signal("GUSDT", { state: { ...newTrade(), phase: "OPEN", fill: 100, filledMs: confirmed } }),
    signal("HUSDT", { plan: plan({ stop: 97.5, tp: [102.5, 105, 107.5] }) }), signal("OLDUSDT", { recordedAt: new Date(now - 60 * M) }),
  ]);
  await takeSignals(now);
  const [a, b] = [await row("AUSDT-1"), await row("BUSDT-1")];
  // Sized for the worst entry: 100.5 to 96, and 0.2% of 100.5 in costs.
  check("half a percent is at risk at the worst entry, costs included", near(a.quantity, 50 / (4.5 + 0.201)) && a.riskUsd === 50 && a.status === "WAITING" && a.fill === null, a);
  check("one already in its zone is bought at the price of now", b.status === "OPEN" && b.fill === 100.4 && b.marketFill === 100.4);
  const why = Object.fromEntries((await db.select().from(traderTrades)).map((t) => [t.symbol, t.reason]));
  check("the others are left with their reason", why.CUSDT === "MOVED" && why.DUSDT === "NO_PRICE" && why.FUSDT === "NO_PRICE" && why.EUSDT === "LATE" && why.GUSDT === "LATE" && why.HUSDT === "SMALL_TARGET", why);
  check("those from before the account are not looked at", !("OLDUSDT" in why));
  put("CUSDT", 99);
  await Promise.all([takeSignals(now), takeSignals(now)]);
  check("a signal is decided once, also by two at the same time", (await row("CUSDT-1")).reason === "MOVED" && (await db.$count(traderTrades)) === 8);

  await db.update(signalLedger).set({ state: { ...newTrade(), phase: "OPEN", status: "ACTIVE", fill: 100, filledMs: now } }).where(eq(signalLedger.id, "AUSDT-1"));
  put("AUSDT", 102);
  forgetAnswers();
  const live = await traderAccount();
  const A = live.running.find((x) => x.symbol === "AUSDT")!;
  check("a waiting order opens when its signal does, and is valued after costs", !A.waiting && near(A.net, (2 - 0.2) * (a.quantity as number)) && live.open.count === 2 && live.open.waiting === 0, A);
  put("AUSDT", 95);
  forgetAnswers();
  check("a price past the stop is a stop", near((await traderAccount()).running.find((x) => x.symbol === "AUSDT")!.net, (-5 - 0.2) * (a.quantity as number)) );

  await end("AUSDT-1", { status: "TP3_HIT", fill: 100, filledMs: now, tpHit: 3, exit: 112, closedMs: now, r: 1.7 });
  await end("BUSDT-1", { status: "STOP_LOSS_HIT", fill: 100, filledMs: now, tpHit: 0, exit: 96, closedMs: now, r: -1.05 });
  await takeSignals(now);
  const [wa, lb] = [await row("AUSDT-1"), await row("BUSDT-1")];
  check("a win is the parts sold at each target less costs", near(wa.net, (0.5 * 4 + 0.25 * 8 + 0.25 * 12 - 0.2) * (a.quantity as number)) && wa.status === "CLOSED", wa.net);
  check("a trade bought higher than its signal loses more than the signal says", near(lb.net, (-4.4 - 100.4 * 0.002) * (b.quantity as number)) && (lb.net as number) < -1.05 * 4 * (b.quantity as number) && (lb.net as number) > -50, lb.net);
  await db.update(signalLedger).set({ r: 99, state: { ...newTrade(), phase: "CLOSED", fill: 100, exit: 500, closedMs: now } }).where(eq(signalLedger.id, "AUSDT-1"));
  await takeSignals(now);
  check("an ended trade never changes", (await row("AUSDT-1")).net === wa.net);
}

console.log("Limits");
{
  await db.execute(sql`truncate signal_ledger, trader_trades`);
  const many = Array.from({ length: 7 }, (_, i) => signal(`L${i}USDT`, { score: 60 + i }));
  for (const m of many) put(m.symbol, 99);
  await db.insert(signalLedger).values(many);
  await takeSignals(now);
  const taken = (await db.select().from(traderTrades)).filter((t) => t.status === "WAITING").map((t) => t.symbol).sort();
  check("five places, for the highest scores", taken.join() === "L2USDT,L3USDT,L4USDT,L5USDT,L6USDT", taken);
  await end("L2USDT-1", { status: "EXPIRED", closedMs: now });
  for (const k of [3, 4, 5, 6]) await end(`L${k}USDT-1`, { status: "STOP_LOSS_HIT", fill: 100.5, filledMs: now, exit: 96, closedMs: now, r: -1 });
  put("NEWUSDT", 99);
  await db.insert(signalLedger).values(signal("NEWUSDT"));
  await takeSignals(now);
  check("one that never entered gives its place back and costs nothing", (await row("L2USDT-1")).status === "NOT_FILLED" && (await row("L2USDT-1")).net === null);
  check("four full losses are 2%, and the day is over", (await row("NEWUSDT-1")).reason === "DAY_LIMIT", await row("NEWUSDT-1"));
  forgetAnswers();
  const acc = await traderAccount();
  check("the page says so", acc.today.stopped && near(acc.today.net, -200) && near(acc.balance, 9800) && acc.decided.taken === 5 && acc.decided.notFilled === 1 && acc.settled.trades === 4, acc.today);
  const tomorrow = now + 86_400_000;
  await db.insert(signalLedger).values(signal("NEXTUSDT", { recordedAt: new Date(tomorrow), plan: plan({ confirmedMs: tomorrow - M, entryExpiresMs: tomorrow + 4 * Q }) }));
  hub.livePrices().set("NEXTUSDT", { symbol: "NEXTUSDT", price: 99, provider: "TEST", updatedAt: tomorrow });
  await takeSignals(tomorrow);
  const next = await row("NEXTUSDT-1");
  check("the next day it trades again, on the smaller balance", next.status === "WAITING" && near(next.riskUsd, 49), next);
  await saveSettings({ trader: { ...rules, enabled: false } });
  await db.insert(signalLedger).values(signal("OFFUSDT"));
  await takeSignals(now);
  check("turned off, it takes nothing", !(await row("OFFUSDT-1")));
  const saved = (await exportBackup()).records?.traderTrades ?? [];
  check("a backup keeps the trades and not the ones it left", saved.length === 6 && saved.every((r) => r.status !== "SKIPPED"), saved.length);
  check("the first paper account is untouched", (await db.$count(paperTrades)) === 0);
  for (const lang of ["ms", "en"] as const) {
    const html = renderToStaticMarkup(createElement(Trader, { data: JSON.parse(JSON.stringify(acc)), error: null, lang }));
    check(`the page (${lang}) shows the loss, the limit and the reasons`, html.includes("$200.00") && html.includes(lang === "ms" ? "Had rugi harian" : "Daily loss limit") && html.includes(lang === "ms" ? "Semua posisi sudah digunakan" : "All positions in use"));
  }
}
console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
