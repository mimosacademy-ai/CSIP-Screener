/**
 * The scanner over two simulated hours with 150 pairs: candles over the socket, an outage of the socket,
 * an outage of the exchange, delisted pairs, one pair that always fails, and a real setup on recorded candles.
 * The clock is moved by hand and the exchange is a stand-in, so nothing here says how fast a real exchange answers.
 * It writes made-up signals, so it only runs on a database whose name ends in "_test".
 * Run: DATABASE_URL=postgresql://.../confluence_test npm run test:continuous
 */
import "./env.mts";
import { readFileSync } from "node:fs";
import { sql } from "drizzle-orm";
import type { Candle } from "../src/lib/providers/types";
import type { Timeframe } from "../src/lib/config";
import type { ScanReport } from "../src/lib/engine/diagnostics";

const name = new URL(process.env.DATABASE_URL ?? "postgresql://x/none").pathname.slice(1);
if (!name.endsWith("_test")) {
  console.error(`This test writes made-up signals, so it only runs on a database whose name ends in "_test". This one is "${name}".`);
  process.exit(1);
}
for (const k of ["ANTHROPIC_API_KEY", "TELEGRAM_BOT_TOKEN", "TELEGRAM_CHAT_ID"]) delete process.env[k];

/* ---------- a clock that can be moved ---------- */
const RealDate = Date;
let shift = 0;
class Clock extends RealDate {
  constructor(...a: unknown[]) {
    if (a.length) super(...(a as [number]));
    else super(Clock.now());
  }
  static now() { return RealDate.now() + shift; }
}
globalThis.Date = Clock as DateConstructor;
const goTo = (t: number) => { shift = t - RealDate.now(); };

const { db } = await import("../src/db");
const t = await import("../src/db/schema");
const { DEFAULT_SETTINGS, TF_MS } = await import("../src/lib/config");
const { runV3Scan } = await import("../src/lib/engine/v3scanner");
const { boardRows } = await import("../src/lib/engine/board");
const { setActivePreset } = await import("../src/lib/engine/presets");
const { acceptFrame, candleStreamStats, followForTest } = await import("../src/lib/stream/candleStream");
const { OVER_LIMIT } = await import("../src/lib/engine/paper");

let passed = 0;
let failed = 0;
function check(label: string, ok: boolean, detail: unknown = "") {
  if (ok) passed++;
  else failed++;
  console.log(`${ok ? "  ok  " : " FAIL "} ${label}${ok || detail === "" ? "" : ` -> ${JSON.stringify(detail)?.slice(0, 1200)}`}`);
}

await db.execute(sql`truncate signals, signal_candidates, market_snapshots, agent_assessments, agent_debates, risk_decisions, lifecycle_events, paper_trades, trade_reviews, strategy_events, model_invocations, candles, instruments, scan_jobs, scan_tasks, tf_analyses restart identity cascade`);
await setActivePreset("scalper");

/* ---------- the stand-in exchange ---------- */
const QUARTER = 15 * 60_000;
const rec = JSON.parse(readFileSync(new URL("./fixtures/btc-okx.json", import.meta.url), "utf8")) as { closedAt: number; frames: Record<string, { from: number; bars: number[][] }> };
const recorded = (tf: Timeframe, k: number): Candle[] => rec.frames[tf].bars.map(([o, h, l, c, v, q], i) => ({ openTimeMs: rec.frames[tf].from + i * TF_MS[tf], closeTimeMs: rec.frames[tf].from + (i + 1) * TF_MS[tf] - 1, open: o * k, high: h * k, low: l * k, close: c * k, volume: v, turnover: q * k }));
const day = Math.floor(rec.closedAt / 86_400_000) * 86_400_000;
const from = day - 505 * 86_400_000;
const at = (x: number) => 100 + 6 * Math.sin(x / 3e8) + 3 * Math.sin(x / 4e7) + Math.sin(x / 9e6);
const path: Candle[] = [];
for (let o = from; o < day + 86_400_000; o += QUARTER) {
  const [a, b] = [at(o), at(o + QUARTER)];
  path.push({ openTimeMs: o, closeTimeMs: o + QUARTER - 1, open: a, close: b, high: Math.max(a, b) + 0.1, low: Math.min(a, b) - 0.1, volume: 1000 + ((o / QUARTER) % 7), turnover: 100_000 });
}
const waves = Object.fromEntries((["15m", "1h", "4h", "1d"] as const).map((tf) => {
  const n = TF_MS[tf] / QUARTER;
  return [tf, Array.from({ length: Math.floor(path.length / n) }, (_, i) => path.slice(i * n, (i + 1) * n)).map((q) => ({ ...q[0], closeTimeMs: q[n - 1].closeTimeMs, close: q[n - 1].close, high: Math.max(...q.map((c) => c.high)), low: Math.min(...q.map((c) => c.low)), volume: q.reduce((a, c) => a + c.volume, 0), turnover: q.reduce((a, c) => a + c.turnover, 0) }))];
}));
/** Six pairs move like the recorded one, where a setup forms at 04:00 UTC. The others follow a wave. */
const COPIES = ["BTCUSDT", "C1USDT", "C2USDT", "C3USDT", "C4USDT", "C5USDT"];
const all = [...COPIES, ...Array.from({ length: 214 }, (_, i) => (i === 0 ? "ETHUSDT" : `W${i}USDT`))];
const BROKEN = "W7USDT";
const series = (symbol: string, tf: Timeframe) => (COPIES.includes(symbol) ? recorded(tf, 1 / (1 + COPIES.indexOf(symbol))) : waves[tf]);
let listed = new Set(all);
let rest = true;
let asked: string[] = [];
const gone = (what: string) => new Error(`HTTP 500 from ${what}`);
const stub = {
  id: "OKX", label: "Stand-in", exchange: "OKX",
  listInstruments: async () => all.map((symbol) => ({ symbol, providerSymbol: symbol, baseCoin: symbol.slice(0, -4), quoteCoin: "USDT", status: listed.has(symbol) ? "Trading" : "Suspended", tickSize: 0.0001, pricePrecision: 4, listedAt: from, provider: "OKX", market: "crypto" })),
  listTickers: async () => all.filter((x) => listed.has(x)).map((symbol) => ({ symbol, lastPrice: 100, priceChangePct24h: 1, turnover24h: 1e9 - all.indexOf(symbol) * 1e6, volume24h: 1e7, high24h: 101, low24h: 99, ts: Date.now() })),
  listSpreads: async () => new Map(all.map((x) => [x, 0.01])),
  getKlines: async ({ symbol, tf, startMs, limit }: { symbol: string; tf: Timeframe; startMs?: number; limit: number }) => {
    asked.push(`${symbol} ${tf}`);
    if (!rest || symbol === BROKEN) throw gone(symbol);
    return series(symbol, tf).filter((c) => c.openTimeMs >= (startMs ?? 0) && c.closeTimeMs < Date.now()).slice(0, limit);
  },
  getFlow: async (symbol: string) => {
    const p = series(symbol, "15m").filter((c) => c.closeTimeMs < Date.now()).at(-1)!.close;
    return { exchange: "OKX", instrument: "USDT_PERPETUAL", symbol, bid: p * 0.99995, ask: p * 1.00005, spreadPct: 0.01, imbalance: -0.2, depthUsd: 5e6, fundingRate: 0.0001, openInterestUsd: 1e8, turnover24h: 1e9, exchangeTimeMs: Date.now(), receivedAtMs: Date.now() };
  },
};
(globalThis as unknown as Record<string, unknown>).__registryState = { active: stub, activeStatus: "ACTIVE_FALLBACK", primary: { id: "BINANCE" }, reports: [], failover: true, primaryUpSince: null, drops: [], checkedAt: 8e15 };
followForTest("OKX");

const members = () => boardRows().then((r) => new Set(r.map((x) => x.symbol)));
/** The frames the socket brings when a quarter closes: its last state, and its confirmation. */
function sendClose(close: number, symbols: Iterable<string>) {
  for (const symbol of symbols) {
    const c = series(symbol, "15m").find((x) => x.openTimeMs === close - QUARTER);
    if (!c) continue;
    const frame = (done: string) => JSON.stringify({ arg: { channel: "candle15m", instId: symbol.replace("USDT", "-USDT-SWAP") }, data: [[String(c.openTimeMs), c.open, c.high, c.low, c.close, 1, c.volume, c.turnover, done].map(String)] });
    acceptFrame(frame("0"));
    acceptFrame(frame("1"));
  }
}
/** The look back over 24 hours runs beside the scans and shares their candles. Five real minutes separate two scans; here nothing does. */
async function lookBackDone() {
  for (let k = 0; k < 600 && (globalThis as { __recentSetups?: { busy: boolean } }).__recentSetups?.busy; k++) await new Promise((r) => setTimeout(r, 50));
}
async function scan(close: number, socket: boolean, pairs: Iterable<string> = []) {
  await lookBackDone();
  goTo(close + 5_000);
  if (socket) sendClose(close, pairs);
  asked = [];
  const t0 = performance.now();
  const r = await runV3Scan();
  const [job] = await db.select().from(t.scanJobs).where(sql`${t.scanJobs.id} = ${r.jobId}`);
  const report = (job.market as { report: ScanReport }).report;
  console.log(`       ${new Date(close).toISOString().slice(11, 16)} UTC: ${report.analysed} analysed, ${report.fresh} fresh, ${report.outdated} out of date, ${report.errors} errors, ${asked.length} requests, ${Math.round(performance.now() - t0)} ms`);
  return { ...r, report };
}
const published = async () => (await db.select({ symbol: t.signals.symbol, id: t.signals.signalId, paper: t.paperTrades.status }).from(t.signals).leftJoin(t.paperTrades, sql`${t.paperTrades.signalId} = ${t.signals.signalId}`));
const T = rec.closedAt - 5 * QUARTER;
/** Requests for pairs that should not need any. Bitcoin is read for the market view even when it is not in the list. */
const needless = () => asked.filter((x) => !x.startsWith(BROKEN) && (listed.has("BTCUSDT") || !x.startsWith("BTCUSDT")));

console.log("The first scan reads everything");
{
  const r = await scan(T, false);
  check("150 pairs are followed out of 220", r.totalPairs === 150 && r.report.monitored === 150 && r.report.eligible === 220 && DEFAULT_SETTINGS.universeSize === 150, r.report);
  check("149 pairs are analysed on three timeframes and the one that fails is an error, not a result", r.report.analysed === 447 && r.report.errors === 3 && r.failedTasks === 3 && r.status === "PARTIAL_FAILURE" && r.report.problems[0]?.symbol === BROKEN, r.report);
  check("four timeframes were read for each", asked.length >= 150 * 4 - 3, asked.length);
  check("the board has every analysed pair", (await members()).size === 149, (await members()).size);
}

console.log("Then the socket is enough");
let watched = await members();
{
  const r = await scan(T + QUARTER, true, watched);
  check("a quarter closes and nothing is asked over REST", needless().length === 0 && r.report.analysed === 447 && r.report.fresh === 447, needless());
  check("no signal before there is a setup", (await published()).length === 0);
}

console.log("A real setup");
{
  const r = await scan(T + 2 * QUARTER, true, watched);
  const out = await published();
  // Bitcoin and Ether were read a moment earlier for the market view, so theirs come from memory.
  check("at 04:00 the hour and the four hours close too, all three from the socket", needless().length === 0 && r.report.fresh === 447 && r.report.sources.STREAM === 147 * 3, [needless(), r.report.sources]);
  check("all six pairs with the setup are found and published, not one or two", r.report.candidates.ready === 6 && out.length === 6 && COPIES.every((x) => out.some((o) => o.symbol === x)), [r.report.candidates, out]);
  const beyond = out.filter((o) => o.paper === OVER_LIMIT).length;
  check("the paper account takes only what its limits allow, the rest is marked", beyond > 0 && beyond < 6, out.map((o) => o.paper));
}

console.log("Socket down");
{
  const r = await scan(T + 3 * QUARTER, false);
  const n = needless().length;
  check("one request per pair fills the gap", r.report.analysed === 447 && r.report.fresh === 447 && n === 149, n);
}

console.log("Socket back");
{
  const r = await scan(T + 4 * QUARTER, true, watched);
  const out = await published();
  check("it goes on without requests", needless().length === 0 && r.report.fresh === 447, asked.length);
  check("the setup that still holds is not published again", out.length === 6 && new Set(out.map((o) => o.id)).size === 6 && r.signalsDetected === 0, out.map((o) => o.id));
}

console.log("Six pairs are delisted");
{
  listed = new Set(all.filter((x) => !COPIES.includes(x)));
  // The list of contracts is kept for ten minutes, so the clock has passed that.
  const r = await scan(T + 5 * QUARTER, true, watched);
  const now = await members();
  check("they leave, six others come, and 150 stay", r.totalPairs === 150 && r.report.monitored === 150 && !COPIES.some((x) => now.has(x)) && r.report.analysed === 447, [r.report.analysed, [...now].slice(0, 3)]);
  check("only the new ones are read from the start", new Set(needless().map((x) => x.split(" ")[0])).size === 6, needless());
  check("their signals stay on record", (await published()).length === 6);
  watched = now;
}

console.log("REST down, socket up");
{
  rest = false;
  const r = await scan(T + 6 * QUARTER, true, watched);
  check("the analysis does not notice", r.report.analysed === 447 && r.report.fresh === 447 && r.report.errors === 3, r.report);
}

console.log("Both down");
{
  const r = await scan(T + 7 * QUARTER, false);
  check("every M15 chart is called out of date; H1 and H4, whose next candle is not due yet, still stand", r.report.outdated === 149 && r.report.analysed === 298 && r.report.fresh === 298 && r.report.problems.every((x) => x.symbol === BROKEN || x.tf === "15m"), r.report);
  check("and no signal comes of them", r.signalsDetected === 0 && (await published()).length === 6);
}

console.log("Both back");
{
  rest = true;
  const r = await scan(T + 8 * QUARTER, true, watched);
  check("the missed candle is fetched and all pairs are current again", r.report.analysed === 447 && r.report.fresh === 447, r.report);
  const [{ holes }] = (await db.execute(sql`select count(*)::int holes from (select open_time_ms - lag(open_time_ms) over (partition by symbol order by open_time_ms) d from candles where tf = '15m') x where d <> ${QUARTER}`)).rows as Array<{ holes: number }>;
  check("the stored candles have no hole", holes === 0, holes);
  const jobs = await db.select({ status: t.scanJobs.status }).from(t.scanJobs);
  check("nine checks ran and none was skipped or aborted", jobs.length === 9 && jobs.every((j) => j.status === "PARTIAL_FAILURE"), jobs);
  check("the socket's frames were all understood", candleStreamStats().malformed === 0);
}

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
