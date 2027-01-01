/**
 * Following 150 pairs: who is chosen, how their candles arrive, what is counted, and what the page shows.
 * The market list, the candles and the socket frames in tests/fixtures were recorded from the exchanges.
 * No database and no network. Run: npm run test:coverage
 */
import "./env.mts";
import { readFileSync } from "node:fs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { BoardRow } from "../src/lib/types";
import type { Candle, InstrumentInfo, Ticker } from "../src/lib/providers/types";
import type { Timeframe } from "../src/lib/config";
import type { StoredSignal } from "../src/lib/engine/validity";

const { DEFAULT_SETTINGS, PRESETS, TF_MS } = await import("../src/lib/config");
const { widen } = await import("../src/lib/settings");
const { applyPresetToSettings } = await import("../src/lib/engine/presets");
const { chooseMembers, eligiblePairs } = await import("../src/lib/engine/universe");
const { CANDLE_FEEDS, combine, combineRange, soundCandle } = await import("../src/lib/stream/candleFeeds");
const stream = await import("../src/lib/stream/candleStream");
const { analyzeFrame } = await import("../src/lib/engine/frame");
const { evaluateCandidate } = await import("../src/lib/engine/signal");
const { recentSetups, standingOf } = await import("../src/lib/engine/recent");
const { RecentList } = await import("../src/components/RecentSetups");
const { diagnose, mustJudge } = await import("../src/lib/engine/diagnostics");
const { byCloseness, classify, DEVELOPING_MIN } = await import("../src/lib/engine/setups");
const { cardState, LIFECYCLE, lifecycleOf } = await import("../src/lib/card");
const { evaluateEntryValidity } = await import("../src/lib/engine/validity");
const { livePrices, priceFromCandle, priceHubStats, setDesiredSymbols, setUrgentSymbols } = await import("../src/lib/stream/priceHub");
const { priceFrame } = await import("../src/lib/stream/feed");

let passed = 0;
let failed = 0;
function check(label: string, ok: boolean, detail: unknown = "") {
  if (ok) passed++;
  else failed++;
  console.log(`${ok ? "  ok  " : " FAIL "} ${label}${ok || detail === "" ? "" : ` -> ${JSON.stringify(detail)?.slice(0, 900)}`}`);
}
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const until = async (f: () => boolean, ms: number) => { const end = Date.now() + ms; while (!f() && Date.now() < end) await wait(20); return f(); };
const load = <T,>(name: string) => JSON.parse(readFileSync(new URL(`./fixtures/${name}.json`, import.meta.url), "utf8")) as T;
const g = globalThis as unknown as Record<string, unknown>;
const QUARTER = 15 * 60_000;
const s = applyPresetToSettings(PRESETS.scalper, DEFAULT_SETTINGS);

/* ---------- recorded market ---------- */
type Market = { at: number; infos: Array<[string, string, string, string, number, number, number | null]>; tickers: Array<[string, number, number, number, number]>; spreads: Array<[string, number]> };
const market = load<Market>("okx-market");
const infos = market.infos.map(([symbol, baseCoin, quoteCoin, status, tickSize, pricePrecision, listedAt]) => ({ symbol, providerSymbol: symbol, baseCoin, quoteCoin, status, tickSize, pricePrecision, listedAt: listedAt ?? undefined, provider: "OKX" })) as unknown as InstrumentInfo[];
const tickers = market.tickers.map(([symbol, lastPrice, priceChangePct24h, turnover24h, volume24h]) => ({ symbol, lastPrice, priceChangePct24h, turnover24h, volume24h, high24h: lastPrice, low24h: lastPrice, ts: market.at })) as unknown as Ticker[];
const spreads = new Map(market.spreads);

console.log("1. Which pairs qualify");
const { pairs, excluded } = eligiblePairs(infos, tickers, spreads, s, market.at);
const chosen = chooseMembers(pairs, 150, null);
{
  check(`150 are chosen out of ${infos.length} listed contracts`, chosen.length === 150 && pairs.length >= 150, pairs.length);
  check("by volume in USDT over 24 hours, highest first", chosen.every((p, i) => i === 0 || chosen[i - 1].turnover >= p.turnover) && pairs.slice(150).every((p) => p.turnover <= chosen[149].turnover));
  check("no pair twice", new Set(chosen.map((p) => p.symbol)).size === 150);
  check("only trading contracts quoted in USDT", chosen.every((p) => p.status === "Trading" && p.quoteCoin === "USDT"));
  check("every listed contract is either eligible or counted as left out", pairs.length + Object.values(excluded).reduce((a, b) => a + b, 0) === infos.length, excluded);
  const btc = infos.find((x) => x.symbol === "BTCUSDT")!;
  const bad = eligiblePairs([{ ...btc, status: "Suspended" }, { ...btc, symbol: "BTCUSDC", quoteCoin: "USDC" }, { ...btc, symbol: "NOPRICEUSDT" }, btc, btc], tickers, spreads, s, market.at);
  check("suspended, other quote coins and pairs without a price are left out, a repeated one counts once", bad.pairs.length === 1 && bad.excluded.nonTradable === 1 && bad.excluded.quoteMismatch === 1 && bad.excluded.missingTicker === 1, bad.excluded);
  const wide = eligiblePairs([btc], tickers, new Map([["BTCUSDT", 5]]), s, market.at).pairs[0];
  check("a wide spread puts a pair on hold and keeps it in view", wide?.held === "wideSpread" && /at most/.test(wide.hold ?? ""), wide);
  const fresh = eligiblePairs([{ ...btc, listedAt: market.at - 86_400_000 }], tickers, spreads, s, market.at).pairs[0];
  check("a new listing is on hold", s.minListingDays <= 1 || fresh?.held === "newListing", fresh);
}

console.log("2. The list changes safely");
{
  const members = new Set(chosen.map((p) => p.symbol));
  const last = chosen[149].symbol;
  const next = pairs[150];
  const shuffled = pairs.map((p) => (p.symbol === next.symbol ? { ...p, turnover: chosen[100].turnover } : p)).sort((a, b) => b.turnover - a.turnover);
  check("between two choices a rising pair does not push one out", chooseMembers(shuffled, 150, members).every((p) => members.has(p.symbol)));
  check("at the next choice it takes its place", chooseMembers(shuffled, 150, null).some((p) => p.symbol === next.symbol) && !chooseMembers(shuffled, 150, null).some((p) => p.symbol === last));
  const without = pairs.filter((p) => p.symbol !== chosen[3].symbol);
  const repaired = chooseMembers(without, 150, members);
  check("a delisted pair is replaced at once", repaired.length === 150 && !repaired.some((p) => p.symbol === chosen[3].symbol) && repaired.some((p) => p.symbol === next.symbol));
  check("fewer qualifying pairs give a shorter list, not an error", chooseMembers(pairs.slice(0, 40), 150, members).length === 40);
  const mine = { ...DEFAULT_SETTINGS, universeSize: 30, maxPairsPerScan: 30, universeRefreshSeconds: 1800, minScore: 77, scanIntervalSeconds: 600 };
  const wider = widen(mine);
  check("stored settings of 30 pairs are raised to 150", wider.universeSize === 150 && wider.maxPairsPerScan === 150 && wider.universeRefreshSeconds === 900);
  check("and nothing else in them changes", JSON.stringify({ ...wider, universeSize: 0, maxPairsPerScan: 0, universeRefreshSeconds: 0 }) === JSON.stringify({ ...mine, universeSize: 0, maxPairsPerScan: 0, universeRefreshSeconds: 0 }));
  check("a larger choice of the user stays", widen({ ...mine, universeSize: 200, maxPairsPerScan: 200 }).universeSize === 200);
}

console.log("3. Subscriptions and recorded frames");
const frames = load<Record<string, string[]>>("candle-frames");
{
  for (const id of ["BINANCE", "BYBIT", "OKX"]) {
    const feed = CANDLE_FEEDS[id];
    const updates = frames[id].flatMap(feed.read);
    check(`${id}: recorded frames give candles of BTC and ETH`, new Set(updates.map((u) => u.symbol)).size === 2 && updates.every((u) => soundCandle(u.candle) && !u.closed && u.candle.openTimeMs % QUARTER === 0), updates[0]);
    const text = JSON.stringify(feed.message("subscribe", chosen.map((p) => feed.topic(p.symbol))));
    check(`${id}: 150 pairs fit one connection`, feed.maxStreams >= 150 && text.length < 21_000, text.length);
  }
  const closed = JSON.parse(frames.OKX.find((x) => x.includes('"data"'))!);
  closed.data[0][8] = "1";
  check("OKX: a confirmed candle is a closed one", CANDLE_FEEDS.OKX.read(JSON.stringify(closed))[0].closed);
  const b = JSON.parse(frames.BINANCE.find((x) => x.includes("kline"))!);
  b.data.k.x = true;
  check("Binance: the same", CANDLE_FEEDS.BINANCE.read(JSON.stringify(b))[0].closed);
  check("a candle with impossible prices is refused", !soundCandle({ openTimeMs: 0, closeTimeMs: QUARTER - 1, open: 1, high: 0.5, low: 2, close: 1, volume: 1, turnover: 1 }));
}

/* ---------- recorded candles ---------- */
type Recorded = { symbol: string; closedAt: number; frames: Record<string, { from: number; bars: number[][] }> };
const btc = load<Recorded>("btc-okx");
const candlesOf = (tf: Timeframe): Candle[] => btc.frames[tf].bars.map(([open, high, low, close, volume, turnover], i) => ({ openTimeMs: btc.frames[tf].from + i * TF_MS[tf], closeTimeMs: btc.frames[tf].from + (i + 1) * TF_MS[tf] - 1, open, high, low, close, volume, turnover }));

console.log("4. History and new candles");
{
  const quarters = new Map(candlesOf("15m").map((c) => [c.openTimeMs, c]));
  const near = (a: number, b: number) => Math.abs(a - b) <= 1e-6 * Math.max(1, Math.abs(b));
  for (const tf of ["1h", "4h"] as const) {
    const real = candlesOf(tf).filter((c) => quarters.has(c.openTimeMs) && quarters.has(c.closeTimeMs + 1 - QUARTER));
    const same = real.filter((c) => { const x = combine((t) => quarters.get(t), tf, c.openTimeMs); return x && x.open === c.open && x.high === c.high && x.low === c.low && x.close === c.close && near(x.volume, c.volume); });
    check(`${real.length} recorded ${tf} candles equal the quarters inside them`, real.length > 20 && same.length === real.length, real.length - same.length);
  }
  const t0 = candlesOf("1h").at(-1)!.openTimeMs;
  check("one missing quarter gives no candle instead of a wrong one", combine((t) => (t === t0 + QUARTER ? undefined : quarters.get(t)), "1h", t0) === null);
  check("nor a series with a hole", combineRange((t) => quarters.get(t), "1h", t0 - 3_600_000, t0 + 3_600_000) === null);
}

console.log("5. Indicators on four timeframes");
const at = (cut: number) => Object.fromEntries((["15m", "1h", "4h", "1d"] as const).map((tf) => [tf, analyzeFrame(candlesOf(tf).filter((c) => c.closeTimeMs < cut), tf, s)]));
const analyses = at(btc.closedAt);
{
  check("each has every indicator with real numbers", Object.values(analyses).every((a) => [a.ema200.value, a.macd.histogram, a.asi.asiSmooth, a.atr.value, a.vuManChu.wt1, a.vuManChu.rsi].every(Number.isFinite) && a.atr.value > 0));
  check("each ends on a closed candle", Object.values(analyses).every((a) => a.closeTimeMs < btc.closedAt));
  check("reading them again gives the same", JSON.stringify(at(btc.closedAt)) === JSON.stringify(analyses));
}

console.log("6. Detection on recorded candles");
const meta = { symbol: "BTCUSDT", tickSize: 0.1, pricePrecision: 1 };
const judge = (a: typeof analyses, d: "LONG" | "SHORT") => evaluateCandidate("15m", d, { analyses: a } as never, s, meta);
const short = judge(analyses, "SHORT");
{
  check("the setup of 04:45 UTC is found, short", short.setup && short.gates.every((x) => x.pass), short.conflicts);
  check("with a stop above, targets below and a reward after costs", short.stopLoss! > short.entryPrice && short.tp1 < short.entryPrice && short.tp3 < short.tp2 && short.tp2 < short.tp1 && short.netRr! >= s.minRiskReward, short);
  check("the opposite side is not a setup at the same time", !judge(analyses, "LONG").setup);
  const earlier = Array.from({ length: 8 }, (_, i) => judge(at(btc.closedAt - (i + 1) * QUARTER), "SHORT"));
  check("it became one on the candle that closed at 04:00 UTC and was none before", earlier.slice(0, 3).every((x) => x.setup) && earlier.slice(3).every((x) => !x.setup), earlier.map((x) => x.setup));
  check("while it holds it stays the same setup, so it is published once", earlier.slice(0, 3).every((x) => x.anchorMs === short.anchorMs));
  check("its trigger is a candle that had closed", short.anchorMs !== null && short.anchorMs! + QUARTER <= btc.closedAt);
}

console.log("7. What was filtered, and by what");
{
  const good = { stale: false, gaps: 0 };
  const needed = ["15m", "1h", "4h", "1d"];
  const fine = Object.fromEntries(needed.map((t) => [t, good]));
  const long = judge(analyses, "LONG");
  const d = diagnose([
    { symbol: "A", tf: "15m", rec: short, error: null, frames: fine, needed },
    { symbol: "B", tf: "15m", rec: long, error: null, frames: fine, needed },
    { symbol: "C", tf: "15m", rec: null, error: "HTTP 500", frames: {}, needed },
    { symbol: "D", tf: "15m", rec: long, error: "1d: only 21 closed bars available", frames: { "15m": good, "1h": good, "4h": good }, needed },
    { symbol: "E", tf: "15m", rec: short, error: null, frames: { ...fine, "1h": { stale: true, gaps: 0 } }, needed },
  ]);
  check("each chart is counted in exactly one place", d.charts === 5 && d.analysed + d.insufficient + d.errors + d.outdated === 5 && d.analysed === 2 && d.errors === 1 && d.insufficient === 1 && d.outdated === 1, d);
  check("a chart that failed is not reported as analysed", d.problems.some((p) => p.symbol === "C" && p.reason === "HTTP 500") && d.fresh === 2, d.problems);
  check("the failing conditions are counted by name", Object.keys(d.failing).length === long.gates.filter((x) => !x.pass).length && Object.values(d.failing).every((n) => n === 1), d.failing);
  check("a full setup always reaches the panel", mustJudge(short) && !mustJudge(long));
}

console.log("8. Three levels");
const row = (symbol: string, rec: typeof short, over: Partial<BoardRow> = {}): BoardRow => ({
  symbol, timeframe: "15m", score: rec.score, checkedAt: new Date(btc.closedAt).toISOString(), change24h: 1, turnover24h: 1e8, entryStatus: null, rank: 1,
  detail: { direction: rec.direction, setup: rec.setup, price: rec.entryPrice, gates: rec.gates, levels: { zoneLow: rec.entryZoneLow, zoneHigh: rec.entryZoneHigh, swingHigh: rec.entryPrice * 1.01, swingLow: rec.entryPrice * 0.99, ema: rec.entryPrice * 1.02 }, reading: { closeTimeMs: btc.closedAt - 1 } },
  ...over,
}) as unknown as BoardRow;
const fail = (names: string[]) => ({ ...short, setup: false, gates: short.gates.map((x) => ({ ...x, pass: !names.some((n) => x.name.startsWith(n)) && x.pass })) });
const developing = classify(row("AAAUSDT", fail(["Ultimate SMC"])))!;
const watch = classify(row("BBBUSDT", fail(["VuManChu", "EMA", "MACD"])))!;
{
  check("a published chart is confirmed and in no other list", classify(row("BTCUSDT", short), {}, new Set(["BTCUSDT:15m:SHORT"])) === null);
  check(`${DEVELOPING_MIN} or more conditions: developing`, developing.level === "DEVELOPING" && !developing.ready && developing.met.length >= DEVELOPING_MIN, developing);
  check("it names what is missing and the price it waits for", developing.missing.some((m) => m.name === "Ultimate SMC") && developing.trigger !== null && developing.trigger.price < short.entryPrice, developing.trigger);
  check("one main indicator without the rest: watchlist", watch.level === "WATCHLIST" && /SMC/.test(watch.why), watch);
  check("nothing at all: no list", classify(row("CCCUSDT", fail(["Ultimate SMC", "VuManChu", "EMA", "MACD", "ASI", "Higher"])))!.level === "NONE");
  check("a large move is worth watching", classify(row("CCCUSDT", fail(["Ultimate SMC", "VuManChu", "EMA", "MACD", "ASI", "Higher"]), { change24h: -14 }))!.level === "WATCHLIST");
  const held = classify(row("DDDUSDT", short), { DDDUSDT: "Spread is 0.4%" })!;
  check("a full setup on a held pair says why it is no signal", held.level === "DEVELOPING" && held.hold === "Spread is 0.4%" && held.missing.some((m) => m.name === "Pair on hold"));
}

console.log("9. Order");
{
  const full = classify(row("EEEUSDT", short, { entryStatus: "NOT_APPROVED" } as never))!;
  const sorted = [watch, developing, full].sort(byCloseness);
  check("the closest to a signal comes first", sorted[0] === full && sorted[1] === developing && sorted[2] === watch);
  check("scores stay between 0 and 100", [short.score, developing.score, watch.score].every((x) => x >= 0 && x <= 100));
}

console.log("10. Validity");
{
  const day = new Date(btc.closedAt);
  const sig = { direction: "SHORT", entryTf: "15m", triggerPrice: 100, entryZoneLow: 99.9, entryZoneHigh: 100.1, entryPrice: null, stopLoss: 101, tp1: 99, tp2: 98, tp3: 97, entryStatus: "WAITING_FOR_ENTRY", confirmedAt: day, detectedAt: day, triggeredAt: null, expiresAt: new Date(btc.closedAt + 3_600_000), exitAt: null, exitPrice: null, realizedR: null, maxFavorableR: null, maxAdverseR: null } as StoredSignal;
  const status = (p: number | null, now = btc.closedAt + 60_000, x: Partial<StoredSignal> = {}) => evaluateEntryValidity({ ...sig, ...x }, p, s, now).entryStatus;
  check("the stop before entry invalidates it", status(101.2) === "INVALIDATED", status(101.2));
  check("time without entry expires it", status(100.5, btc.closedAt + 3_700_000) === "EXPIRED", status(100.5, btc.closedAt + 3_700_000));
  const card = (entryStatus: string, price: number) => { const r = { direction: "SHORT", entryStatus, zoneLow: 99.9, zoneHigh: 100.1, firstStop: 101, stop: 101, tp1: 99, tp2: 98, tp3: 97, trail: null, expiresAt: new Date(btc.closedAt + 3_600_000).toISOString() }; return lifecycleOf(entryStatus, cardState(r, price, btc.closedAt + 1000)); };
  const seen = [card("WAITING_FOR_ENTRY", 100), card("WAITING_FOR_ENTRY", 99.5), card("ACTIVE", 99.5), card("INVALIDATED", 100), card("EXPIRED", 100)];
  check("the five states on a card", seen.join() === "ACTIVE,WAITING FOR ENTRY,TRIGGERED,INVALIDATED,EXPIRED" && seen.every((x) => LIFECYCLE.includes(x)), seen);
}

/* ---------- a socket that can be broken ---------- */
type FakeSocket = { url: string; readyState: number; sent: string[]; onopen?: () => void; onmessage?: (e: { data: string }) => void; onclose: ((e: { code: number }) => void) | null };
const sockets: FakeSocket[] = [];
let refuse = false;
class Fake {
  static OPEN = 1;
  readyState = 0;
  sent: string[] = [];
  onopen?: () => void;
  onmessage?: (e: { data: string }) => void;
  onclose: ((e: { code: number }) => void) | null = null;
  constructor(public url: string) {
    sockets.push(this);
    setTimeout(() => { if (refuse) { this.readyState = 3; this.onclose?.({ code: 1006 }); } else if (this.readyState === 0) { this.readyState = 1; this.onopen?.(); } }, 2);
  }
  send(m: string) { this.sent.push(m); }
  close() { if (this.readyState < 3) { this.readyState = 3; this.onclose?.({ code: 1005 }); } }
}
globalThis.WebSocket = Fake as never;
const activate = (id: string) => { g.__registryState = { active: { id, label: id }, activeStatus: id === "BINANCE" ? "CONNECTED" : "ACTIVE_FALLBACK", primary: { id: "BINANCE" }, reports: [], failover: id !== "BINANCE", primaryUpSince: null, drops: [], checkedAt: Date.now() + 1e9 }; };
const symbols = chosen.map((p) => p.symbol);
const okx = (symbol: string, open: number, close: number, done: boolean) => JSON.stringify({ arg: { channel: "candle15m", instId: symbol.replace(/USDT$/, "-USDT-SWAP") }, data: [[String(open), "1", "2", "0.5", String(close), "10", "10", "10", done ? "1" : "0"]] });
const bybit = (symbol: string, open: number, done: boolean) => JSON.stringify({ topic: `kline.15.${symbol}`, data: [{ start: open, interval: "15", open: "1", close: "1.5", high: "2", low: "0.5", volume: "10", turnover: "10", confirm: done }] });
const quarterNow = () => Math.floor(Date.now() / QUARTER) * QUARTER;
const asked = (w: FakeSocket) => w.sent.filter((m) => m.startsWith("{")).flatMap((m) => { const j = JSON.parse(m) as { op?: string; args?: Array<string | { instId: string }> }; return j.op === "subscribe" ? j.args!.map((a) => (typeof a === "string" ? a : a.instId)) : []; });

console.log("11. When the connection breaks");
{
  activate("OKX");
  setDesiredSymbols(symbols);
  stream.startCandleStream(symbols);
  await until(() => sockets.length === 1 && sockets[0].readyState === 1, 500);
  await wait(5);
  const first = sockets[0];
  check("one connection asks for all 150 pairs, each once", asked(first).length === 150 && new Set(asked(first)).size === 150, asked(first).length);
  check("in messages below the exchange's size limit", first.sent.length <= 60 && first.sent.every((m) => m.length < 64_000), first.sent.length);
  const open = quarterNow();
  for (const x of symbols) first.onmessage!({ data: okx(x, open, 1.1, false) });
  let st = stream.candleStreamStats();
  check("all 150 count as received only once their candles arrive", st.status === "STREAMING" && st.receiving === 150 && st.silent.length === 0, st);
  check("a forming candle is never handed out as closed", stream.streamedQuarter("OKX", "BTCUSDT", open) === undefined && stream.formingCandle("OKX", "BTCUSDT")?.candle.close === 1.1);
  const closedOpen = open - QUARTER;
  first.onmessage!({ data: okx("BTCUSDT", closedOpen, 1.2, true) });
  check("a confirmed past bucket is closed without clearing the current preview", stream.streamedQuarter("OKX", "BTCUSDT", closedOpen)?.close === 1.2 && stream.formingCandle("OKX", "BTCUSDT")?.candle.close === 1.1);
  first.onmessage!({ data: okx("BTCUSDT", closedOpen, 1.9, false) });
  check("a late frame does not undo it", stream.streamedQuarter("OKX", "BTCUSDT", closedOpen)?.close === 1.2 && stream.formingCandle("OKX", "BTCUSDT")?.candle.close === 1.1);
  first.onmessage!({ data: "not json" });
  first.onmessage!({ data: okx("ETHUSDT", open, 99, true) });
  st = stream.candleStreamStats();
  check("broken frames are counted and hurt nobody else", st.malformed === 2 && st.receiving === 150 && stream.streamedQuarter("OKX", "ETHUSDT", open) === undefined, st);
  check("a pair silent for three minutes is no longer called monitored", stream.candleStreamStats(Date.now() + stream.PAIR_SILENT_MS + 1000).receiving === 0);

  stream.startCandleStream([...symbols.slice(0, 149), "NEWUSDT"]);
  const tail = first.sent.slice(-2).join();
  check("a change of the list sends only the difference", /unsubscribe/.test(tail) && tail.includes("NEW-USDT-SWAP") && !tail.includes("ETH-USDT-SWAP") && stream.candleStreamStats().subscribed === 150, tail);
  stream.startCandleStream(symbols);

  first.readyState = 3;
  first.onclose!({ code: 1006 });
  check("a lost connection is reported at once", stream.candleStreamStats().status === "CONNECTING" && /1006/.test(stream.candleStreamStats().lastError ?? ""));
  check("candles that had closed are kept", stream.streamedQuarter("OKX", "BTCUSDT", closedOpen)?.close === 1.2);
  refuse = true;
  check("it is opened again by itself", await until(() => sockets.length === 2, 4000), sockets.length);
  const t1 = Date.now();
  await wait(10);
  refuse = false;
  check("after a refusal it waits longer", (await until(() => sockets.length === 3, 9000)) && Date.now() - t1 >= 3900, Date.now() - t1);
  await wait(10);
  check("and asks for all 150 again", asked(sockets[2]).length === 150, asked(sockets[2]).length);
  sockets[2].onmessage!({ data: okx("BTCUSDT", open, 1.3, false) });
  first.onmessage!({ data: okx("SOLUSDT", open, 7, true) });
  check("the old connection is not listened to any more", stream.streamedQuarter("OKX", "SOLUSDT", open) === undefined);
  stream.tickCandleStream(Date.now() + 25_000);
  check("it is kept alive with a ping", sockets[2].sent.at(-1) === "ping");
  stream.tickCandleStream(Date.now() + 31_000);
  check("one that went silent is replaced", stream.candleStreamStats().status === "CONNECTING" && /Silent/.test(stream.candleStreamStats().lastError ?? "") && sockets[2].readyState === 3, stream.candleStreamStats());
}

console.log("12. When the exchange changes");
{
  const open = quarterNow() - QUARTER;
  const n = sockets.length;
  activate("BYBIT");
  stream.tickCandleStream();
  await until(() => sockets.length > n && sockets.at(-1)!.readyState === 1, 1000);
  await wait(10);
  const now = sockets.at(-1)!;
  check("the stream moves to the exchange in use", /bybit/.test(now.url) && asked(now).length === 150 && stream.candleStreamStats().provider === "BYBIT", stream.candleStreamStats());
  check("candles of the other exchange are gone", stream.streamedQuarter("OKX", "BTCUSDT", open) === undefined && stream.streamedQuarter("BYBIT", "BTCUSDT", open) === undefined);
  now.onmessage!({ data: bybit("BTCUSDT", open, true) });
  check("a candle belongs to the exchange it came from", stream.streamedQuarter("BYBIT", "BTCUSDT", open)?.close === 1.5 && stream.streamedQuarter("OKX", "BTCUSDT", open) === undefined);
  activate("GATE");
  stream.tickCandleStream();
  await wait(20);
  check("an exchange without this feed is read over REST, and said so", stream.candleStreamStats().status === "REST_ONLY", stream.candleStreamStats().status);
}

console.log("13. Prices of 150 pairs");
{
  (g.__priceHub as { provider: string }).provider = "OKX";
  setUrgentSymbols(["SOLUSDT"]);
  priceFromCandle("OKX", "XRPUSDT", 2.5);
  check("a candle gives a price to a pair without a ticker", livePrices().get("XRPUSDT")?.price === 2.5 && livePrices().get("XRPUSDT")?.provider === "OKX");
  priceFromCandle("BYBIT", "XRPUSDT", 9);
  check("never from another exchange", livePrices().get("XRPUSDT")?.price === 2.5);
  priceFromCandle("OKX", "SOLUSDT", 7);
  check("a pair with an open signal is left to its ticker", livePrices().get("SOLUSDT")?.price !== 7);
  check("the pairs without a price are counted", priceHubStats().desired === 150);
  const now = Date.now();
  const point = (symbol: string, price: number) => [symbol, { symbol, price, prevPrice: price, direction: "FLAT" as const, updatedAt: now, provider: "OKX" }] as const;
  const sent = { provider: "", prices: new Map(), stale: new Set() } as unknown as Parameters<typeof priceFrame>[0];
  const later = (x: string) => x !== "SOLUSDT";
  const one = priceFrame(sent, new Map([point("SOLUSDT", 1), point("XRPUSDT", 1)]), "OKX", now, 25_000, later);
  const two = priceFrame(sent, new Map([point("SOLUSDT", 2), point("XRPUSDT", 2)]), "OKX", now, 25_000, later);
  const three = priceFrame(sent, new Map([point("SOLUSDT", 2), point("XRPUSDT", 2)]), "OKX", now, 25_000);
  const has = (f: unknown, x: string) => JSON.stringify(f)?.includes(x) ?? false;
  check("the page gets every pair at first, then the urgent ones, then the rest", has(one, "SOLUSDT") && has(one, "XRPUSDT") && has(two, "SOLUSDT") && !has(two, "XRPUSDT") && has(three, "XRPUSDT") && !has(three, "SOLUSDT"), [one, two, three]);
}

console.log("14. What the page shows");
{
  const { CoveragePanel } = await import("../src/components/CoveragePanel");
  const { SetupLists } = await import("../src/components/SetupLists");
  const now = Date.now();
  const report = {
    ...diagnose([]), charts: 150, analysed: 149, insufficient: 1, fresh: 149, failing: { "Ultimate SMC": 141, "VuManChu Cipher B": 120 }, onlyFailing: { "Ultimate SMC": 3 }, target: 150, discovered: 557, eligible: 176, monitored: 150, excluded, held: { wideSpread: 34, bigMove: 1, newListing: 1 },
    candidates: { raw: 8, ready: 2, onHold: 1, judged: 5, notJudged: 0, approved: 1, rejected: 1, waiting: 3, noData: 0, published: 1 }, sources: { STREAM: 600 }, closeToReadingMs: 7000, slowestChartMs: 30,
  };
  const brief = {
    at: now, target: 150, provider: { active: "OKX", primary: "BINANCE", status: "ACTIVE_FALLBACK", failover: true, trouble: null }, stream: { status: "STREAMING", provider: "OKX", wanted: 150, subscribed: 150, receiving: 148, silent: ["AUSDT", "BUSDT"], messages: 1, closedCandles: 1, malformed: 0, reconnects: 0, lastMessageAt: now, lastError: null },
    prices: { transport: "WEBSOCKET", state: "BACKUP ACTIVE", followed: 150, current: 150, stale: 0, lastMessageAt: now }, lastScan: { id: 1, status: "COMPLETED", at: new Date(now).toISOString(), ageMs: 1000, durationMs: 1480 }, current: true, listChosenAt: now, nextScanAt: null, scanning: false, report,
    signals: { open: 1, waiting: 0, running: 1, overLimit: 0, expired24h: 0, invalidated24h: 0, ended24h: 0 }, levels: { developing: 30, watchlist: 100, none: 20, charts: 150 },
  };
  const panel = (d: unknown) => renderToStaticMarkup(createElement(CoveragePanel, { data: d as never, error: null, at: now }));
  const html = panel(brief);
  check("the target, the pairs received and the charts analysed are three different numbers", ["150 pairs", "148 of 150", "149 of 150", "557", "176"].every((x) => html.includes(x)), html.slice(0, 600));
  check("the silent pairs are named", html.includes("silent: A, B"));
  check("the count of every condition is there", html.includes("Ultimate SMC") && html.includes("141"));
  const old = panel({ ...brief, current: false, lastScan: { ...brief.lastScan, ageMs: 7_200_000 } });
  check("an old check is not shown as a current one", !old.includes("149 of 150") && old.includes("not shown as current"));

  const many = (n: number, base: object) => Array.from({ length: n }, (_, i) => ({ ...base, symbol: `C${i}USDT`, preview: null }));
  const lists = renderToStaticMarkup(createElement(SetupLists, { data: { developing: many(30, developing), watchlist: many(100, watch), current: true } as never, error: null, at: now }));
  check("developing setups and the watchlist are separate sections", lists.includes('aria-label="Developing setups"') && lists.includes('aria-label="Market watchlist"'));
  check("every developing setup is marked as not confirmed", lists.split("Not yet confirmed</span>").length - 1 === 20 && /Do not enter/.test(lists));
  check("what is not drawn yet is counted on a button", lists.includes("Show the other 10") && lists.includes("Show the other 80"));
}

console.log("15. Setups that formed while the server slept");
{
  const eth = load<Recorded>("eth-okx");
  const all = (tf: Timeframe): Candle[] => eth.frames[tf].bars.map(([open, high, low, close, volume, turnover], i) => ({ openTimeMs: eth.frames[tf].from + i * TF_MS[tf], closeTimeMs: eth.frames[tf].from + (i + 1) * TF_MS[tf] - 1, open, high, low, close, volume, turnover }));
  const until = (tf: Timeframe, ms: number) => all(tf).filter((c) => c.closeTimeMs < ms);
  const back = (now: number) => recentSetups({ symbol: "ETHUSDT", tf: "15m", candles: until("15m", now), htf: { "1h": until("1h", now), "4h": until("4h", now), "1d": until("1d", now) }, settings: s, now });
  const live = (now: number) => {
    const read = Object.fromEntries((["15m", "1h", "4h", "1d"] as const).map((tf) => [tf, analyzeFrame(until(tf, now), tf, s)]));
    const mtf = { rows: Object.keys(read).map((tf) => ({ tf, stale: false, gaps: 0 })), analyses: read } as never;
    return evaluateCandidate("15m", "SHORT", mtf, s, { symbol: "ETHUSDT", tickSize: 0, pricePrecision: 8 });
  };
  const found = back(eth.closedAt);
  check("both setups of a recorded day are found again", found.length === 2 && found.every((x) => x.plan.direction === "SHORT"), found);
  const [lost, open] = found;
  const then = live(lost.plan.confirmedMs);
  check("a scan at that moment gives the same setup, with the same stop and score", then.setup && Math.abs((then.stopLoss as number) - lost.plan.stop) < 1e-9 && then.score === lost.score && then.anchorMs === lost.anchorMs, [then.stopLoss, lost.plan.stop, then.score, lost.score]);
  check("a scan after the sleep does not see it, which is why it was lost", !live(eth.closedAt).setup);
  check("the one that ended has a result after costs, the other is still open", lost.state.status === "STOP_LOSS_HIT" && (lost.state.r as number) < -1 && open.state.phase === "OPEN" && open.state.r === null, found.map((x) => x.state));
  check("nothing older than 24 hours is listed", back(lost.plan.confirmedMs + 86_400_000 + QUARTER).every((x) => x.anchorMs !== lost.anchorMs));
  check("looking again later changes no level", back(eth.closedAt - 2 * QUARTER).find((x) => x.anchorMs === lost.anchorMs)?.plan.stop === lost.plan.stop);

  const { plan, state } = open;
  const mid = (plan.zoneLow + plan.zoneHigh) / 2;
  const soon = plan.confirmedMs + 60_000;
  check("in the zone within the entry time", standingOf({ plan, state }, mid, soon) === "IN_ZONE");
  check("outside it, without a price, too late, after TP1 and ended are told apart", standingOf({ plan, state }, plan.zoneHigh * 1.01, soon) === "AWAY" && standingOf({ plan, state }, null, soon) === "NO_PRICE" && standingOf({ plan, state }, mid, plan.entryExpiresMs) === "RUNNING" && standingOf({ plan, state: { ...state, tpHit: 1 } }, mid, soon) === "RUNNING" && standingOf({ plan, state: lost.state }, mid, soon) === "ENDED");
  check("one that was never entered ends with its entry time", standingOf({ plan, state: { ...state, phase: "PENDING" } }, mid, plan.entryExpiresMs) === "ENDED");

  const row = { id: "a", symbol: "ETHUSDT", exchange: "OKX", tf: "15m", direction: "SHORT", score: 80, hold: null, published: false, confirmedAt: plan.confirmedMs, expiresAt: plan.entryExpiresMs, zoneLow: 1, zoneHigh: 2, stop: 3, tp1: 0.5, price: 1.5, standing: "IN_ZONE", status: "ACTIVE", tpHit: 0, r: null, openR: 0.1 };
  const show = (lang: "ms" | "en", d: object) => renderToStaticMarkup(createElement(RecentList, { lang, error: null, data: { at: 0, hours: 24, ready: true, pairs: 150, unread: 0, rows: [], ended: { trades: 0, up: 0, averageR: null }, ...d } as never }));
  const full = show("ms", { rows: [row, { ...row, id: "b", standing: "ENDED", status: "STOP_LOSS_HIT", r: -1.12, published: true }], ended: { trades: 1, up: 0, averageR: -1.12 } });
  check("the page says they are for reference and shows the losses", full.includes("bukan isyarat yang disahkan") && full.includes("Kena stop loss") && full.includes("0 untung, 1 rugi") && full.includes("rugi 1.12 USDT"), full);
  check("a published signal is marked as one", full.split(">Isyarat<").length === 2);
  check("before the first look back it says so, instead of saying there were none", show("ms", { ready: false }).includes("sedang membaca semula") && show("en", {}).includes("No setup met every condition on 150 pairs"));
}

console.log("16. A day without a pause");
{
  activate("OKX");
  stream.tickCandleStream();
  await until(() => sockets.at(-1)!.readyState === 1 && /okx/.test(sockets.at(-1)!.url), 1000);
  const ws = sockets.at(-1)!;
  const start = Math.floor(Date.now() / 86_400_000) * 86_400_000 - 2 * 86_400_000;
  const closes = 2 * 96;
  const t0 = performance.now();
  for (let i = 0; i < closes; i++) for (const x of symbols) {
    ws.onmessage!({ data: okx(x, start + i * QUARTER, 1 + (i % 9) / 10, false) });
    ws.onmessage!({ data: okx(x, start + i * QUARTER, 1 + (i % 9) / 10, true) });
  }
  const ms = performance.now() - t0;
  const last = start + (closes - 1) * QUARTER;
  const quarter = (x: string) => (t: number) => stream.streamedQuarter("OKX", x, t);
  check(`two days of candles for 150 pairs are taken in ${Math.round(ms)} ms, none lost`, symbols.every((x) => stream.streamedQuarter("OKX", x, last)) && stream.candleStreamStats().malformed === 2);
  check("the last day is whole for each of them", symbols.every((x) => combine(quarter(x), "1d", start + 86_400_000) !== null));
  check("older ones are let go, so memory does not grow", stream.streamedQuarter("OKX", "BTCUSDT", start) === undefined);
  stream.stopCandleStream();
  check("stopping forgets everything", stream.candleStreamStats().status === "OFF" && stream.candleStreamStats().subscribed === 0);
}

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
