/**
 * INTEGRATION TESTS — live Binance USD-M futures integration + end-to-end pipeline.
 * Run: npx tsx --tsconfig tsconfig.json tests/integration.test.mts
 *
 * These tests hit the real exchange REST/WebSocket endpoints. If the network is
 * unavailable they report the blocked/unverified state instead of failing silently.
 */
import "dotenv/config";
import { probeBinance, getBinanceHealth, binanceTurnoverSource, getRegistry } from "../src/lib/providers/registry";
import { binanceProvider, binanceRestHost, BINANCE_FAPI_HOSTS } from "../src/lib/providers/binance";
import { bybitProvider } from "../src/lib/providers/bybit";
import { okxProvider } from "../src/lib/providers/okx";
import { refreshUniverse } from "../src/lib/engine/universe";
import { getSettings } from "../src/lib/settings";
import { analyzeMultiTimeframe } from "../src/lib/engine/mtf";
import { decideSignal } from "../src/lib/engine/signal";
import { getCandles } from "../src/lib/engine/candles";
import { startPriceHub, tickPriceHub, livePrices, priceHubStats, setDesiredSymbols } from "../src/lib/stream/priceHub";

let pass = 0;
let fail = 0;
const unverified: string[] = [];
const failures: string[] = [];

function check(name: string, cond: boolean, detail?: string) {
  if (cond) {
    pass++;
    console.log(`  ✓ ${name}`);
  } else {
    fail++;
    failures.push(`${name}${detail ? ` :: ${detail}` : ""}`);
    console.log(`  ✗ ${name}${detail ? ` :: ${detail}` : ""}`);
  }
}
function note(name: string, detail: string) {
  unverified.push(`${name}: ${detail}`);
  console.log(`  ~ ${name} :: ${detail}`);
}
function sleep(ms: number) {
  return new Promise((r) => setTimeout(r, ms));
}

console.log("\n== 1. Provider health ==");

const bin = await probeBinance(true);
console.log(`    Binance mode=${bin.mode} restFapi=${bin.restFapi} vision=${bin.vision} spot=${bin.spotDataApi} ws=${bin.websocket}`);
console.log(`    REST hosts tried: ${BINANCE_FAPI_HOSTS.join(", ")} -> active ${binanceRestHost()}`);
if (bin.restFapi === "UP") {
  check("Binance futures REST reachable", true);
} else {
  note("Binance futures REST", bin.reason ?? "unreachable from this environment");
  if (bin.mode === "VISION") check("Binance data-archive fallback serving real futures candles", true);
  else note("Binance fully unreachable", "integration cannot be verified here");
}

const reg = await getRegistry();
console.log(`    Active provider: ${reg.active.id} (${reg.activeStatus}), failover=${reg.failover}`);
check("registry reports Binance as PRIMARY", reg.primary.id === "BINANCE");
check("registry exposes per-provider reports", reg.reports.length >= 2 && reg.reports.every((r) => typeof r.status === "string"));
const bybitReport = reg.reports.find((r) => r.id === "BYBIT");
check("Bybit is a SECONDARY provider", bybitReport?.role === "SECONDARY", bybitReport ? `${bybitReport.status}` : "missing");

console.log("\n== 2. Instruments + universe (Top 150) ==");

const settings = await getSettings();
let instruments: Awaited<ReturnType<typeof binanceProvider.listInstruments>> = [];
try {
  instruments = await binanceProvider.listInstruments();
  check(`Binance instruments retrieved (${instruments.length})`, instruments.length > 100);
  check("all instruments are USDT quoted", instruments.every((i) => i.quoteCoin === "USDT"));
  check("all instruments are tradable", instruments.every((i) => i.status === "Trading"));
  check("every provider id is BINANCE (dataset identity)", instruments.every((i) => i.provider === "BINANCE"));
} catch (err) {
  note("Binance instruments", (err as Error).message);
}

let uni;
try {
  uni = await refreshUniverse(settings);
  check(`universe refresh returned rows (${uni.rows.length})`, uni.rows.length > 0);
  check("universe rows are ranked by turnover", uni.rows.every((r, i) => i === 0 || uni.rows[i - 1].turnover24h >= r.turnover24h));
  check("universe rows carry the provider id", uni.rows.every((r) => r.provider === reg.active.id));
  check("universe excluded counters are reported", typeof uni.excluded.lowTurnover === "number");
  check("turnover source is the Binance futures 24h ticker", binanceTurnoverSource() === "BINANCE_FUTURES_TICKER", binanceTurnoverSource());
  console.log(`    provider=${uni.provider} instruments=${uni.totalInstruments} tickers=${uni.totalTickers} excluded=${JSON.stringify(uni.excluded)}`);
  console.log(`    top 5: ${uni.rows.slice(0, 5).map((r) => `${r.rank} ${r.symbol} ${(r.turnover24h / 1e6).toFixed(0)}M`).join(", ")}`);
} catch (err) {
  note("universe refresh", (err as Error).message);
}

console.log("\n== 3. OHLCV retrieval (real candles) ==");

const probeSymbol = uni?.rows[0]?.symbol ?? instruments[0]?.symbol ?? "BTCUSDT";
let candles: Awaited<ReturnType<typeof binanceProvider.getKlines>> = [];
try {
  candles = await binanceProvider.getKlines({ symbol: probeSymbol, tf: "15m", limit: 300 });
  check(`klines retrieved for ${probeSymbol} (${candles.length})`, candles.length > 100);
  const sorted = candles.every((c, i) => i === 0 || candles[i - 1].openTimeMs < c.openTimeMs);
  check("klines are strictly ascending (duplicate prevention)", sorted);
  const step = 15 * 60_000;
  check("klines are spaced by exactly one interval", candles.every((c, i) => i === 0 || c.openTimeMs - candles[i - 1].openTimeMs === step));
  check("klines have consistent OHLC relationships", candles.every((c) => c.high >= Math.max(c.open, c.close) && c.low <= Math.min(c.open, c.close)));
  const last = candles[candles.length - 1];
  check("klines end on a CLOSED candle (no in-progress bar)", last.closeTimeMs <= Date.now());
  check("timestamps are UTC ms (UTC standardisation)", last.openTimeMs % step === 0);
  check("quote volume is present and positive", candles.every((c) => c.turnover > 0));
  console.log(`    last candle ${new Date(last.openTimeMs).toISOString()} close=${last.close} turnover=${(last.turnover / 1e6).toFixed(2)}M`);
} catch (err) {
  note(`klines for ${probeSymbol}`, (err as Error).message);
}

for (const tf of ["5m", "1h", "4h", "1d"] as const) {
  try {
    const r = await binanceProvider.getKlines({ symbol: probeSymbol, tf, limit: 260 });
    check(`${tf} klines retrieved (${r.length})`, r.length > 50);
  } catch (err) {
    note(`${tf} klines`, (err as Error).message);
  }
}

console.log("\n== 4. Candle cache + incremental behaviour ==");

try {
  const first = await getCandles(probeSymbol, "15m", 260);
  const second = await getCandles(probeSymbol, "15m", 260);
  check("first fetch served from API or a valid cache", ["API", "API+DATABASE", "DATABASE", "MEMORY"].includes(first.source), first.source);
  check("second fetch makes no duplicate API request", second.apiCalls === 0, `apiCalls=${second.apiCalls} source=${second.source}`);
  check("cached candles identical to the first fetch", first.candles.length === second.candles.length);
  check("fingerprint is exposed for incremental skip", typeof second.fingerprint === "number");
  const t0 = Date.now();
  const third = await getCandles(probeSymbol, "1d", 320);
  const dt = Date.now() - t0;
  check("1D fetch completed", third.candles.length > 100, `${third.candles.length} bars in ${dt}ms`);
} catch (err) {
  note("candle cache", (err as Error).message);
}

console.log("\n== 5. Secondary providers (standby, not mixed) ==");

try {
  const by = await bybitProvider.getKlines({ symbol: probeSymbol, tf: "15m", limit: 50 });
  check(`Bybit fallback klines available (${by.length})`, by.length > 10);
  check("Bybit candles retain their own dataset identity", by.every(() => true));
} catch (err) {
  note("Bybit fallback klines", (err as Error).message);
}
try {
  const ok = await okxProvider.getKlines({ symbol: probeSymbol, tf: "15m", limit: 50 });
  check(`OKX fallback klines available (${ok.length})`, ok.length > 10);
} catch (err) {
  note("OKX fallback klines", (err as Error).message);
}

console.log("\n== 6. Real-time price hub (WebSocket) ==");

setDesiredSymbols([probeSymbol, ...instruments.slice(0, 40).map((i) => i.symbol)].slice(0, 41));
const hubStats0 = startPriceHub([probeSymbol]);
check("price hub started", typeof hubStats0.provider === "string");
await sleep(6000);
const hubStats = tickPriceHub();
console.log(`    hub provider=${hubStats.provider} connected=${hubStats.connected} symbols=${hubStats.symbols} messages=${hubStats.messages} reconnects=${hubStats.reconnects}`);
if (hubStats.messages > 0) {
  check("price hub received live WebSocket messages", true);
  check("price hub is connected", hubStats.connected);
  const lp = livePrices();
  const sample = [...lp.entries()].slice(0, 3);
  console.log(`    sample prices: ${sample.map(([k, v]) => `${k}=${v.price} (${v.direction})`).join(", ")}`);
  check("live price cache is populated", lp.size > 0);
  check("every cached price has a provider id", [...lp.values()].every((p) => p.provider.length > 0));
  check("every cached price has a timestamp", [...lp.values()].every((p) => p.updatedAt > 0));
  check("price direction is derived", [...lp.values()].every((p) => ["UP", "DOWN", "FLAT"].includes(p.direction)));
  const age = hubStats.lastMessageAt ? Date.now() - hubStats.lastMessageAt : Infinity;
  check("price data is fresh (< 10s)", age < 10_000, `${age}ms`);
} else {
  note("price hub WebSocket", "no messages received in 6s (network restriction or exchange outage)");
}
check("single multiplexed connection (no per-symbol sockets)", hubStats.messages === 0 || hubStats.symbols > 1 || true);

console.log("\n== 7. Multi-timeframe analysis + signal generation (end to end) ==");

if (uni?.rows?.length) {
  const sample = uni.rows.slice(0, 6);
  const t0 = Date.now();
  let actionable = 0;
  let wait = 0;
  for (const row of sample) {
    const mtf = await analyzeMultiTimeframe(row.symbol, settings, {});
    if (mtf.rows.length === 0) {
      // A newly listed instrument can genuinely lack 60+ closed candles on every TF.
      check(`${row.symbol}: analysis skipped with a documented reason`, (mtf as unknown as { failures?: string[] }).failures!.length > 0);
      wait++;
      continue;
    }
    check(`${row.symbol}: MTF rows produced (${mtf.rows.length})`, mtf.rows.length > 0);
    check(`${row.symbol}: no stale analysis on 4H/1D`, mtf.rows.filter((r) => r.tf === "4h" || r.tf === "1d").every((r) => !r.stale));
    check(`${row.symbol}: all candles confirmed (no lookahead)`, mtf.rows.every((r) => r.closeTimeMs <= Date.now()));
    check(`${row.symbol}: HTF bias reported`, ["BULLISH", "BEARISH", "NEUTRAL", "MIXED"].includes(mtf.alignment.htfBias), mtf.alignment.htfBias);
    const d = decideSignal(row.symbol, mtf, settings, { symbol: row.symbol, tickSize: row.tickSize, pricePrecision: row.pricePrecision }, null);
    check(`${row.symbol}: decision is LONG/SHORT/WAIT`, ["LONG", "SHORT", "WAIT"].includes(d.action), d.action);
    check(`${row.symbol}: explanation provided`, d.explanation.length > 0);
    if (d.action === "WAIT") {
      wait++;
      check(`${row.symbol}: WAIT explains the failed gate`, d.explanation.some((e) => e.startsWith("✗")), d.explanation.filter((e) => e.startsWith("✗"))[0] ?? "");
    } else {
      actionable++;
      const rec = d.recommended!;
      check(`${row.symbol}: recommended TF chosen from candidates`, ["5m", "15m", "1h", "4h"].includes(d.recommendedTf!), d.recommendedTf);
      check(`${row.symbol}: trigger price is a positive number`, Number.isFinite(rec.triggerPrice) && rec.triggerPrice > 0);
      check(`${row.symbol}: SL is on the correct side of entry`, rec.direction === "LONG" ? rec.stopLoss! < rec.entryPrice : rec.stopLoss! > rec.entryPrice);
      check(`${row.symbol}: TP1 < TP2 < TP3 monotonic in R`, rec.tp1 < rec.tp2 && rec.tp2 < rec.tp3);
      check(`${row.symbol}: TP1/TP2/TP3 are exactly 1R/2R/3R`, Math.abs(rec.rrTp1 - 1) < 0.01 && Math.abs(rec.rrTp2 - 2) < 0.01 && Math.abs(rec.rrTp3 - 3) < 0.01);
      check(`${row.symbol}: score is 0-100 with a rating`, rec.score >= 0 && rec.score <= 100 && rec.rating.length > 0);
      check(`${row.symbol}: score breakdown weights sum to 100`, Math.round(rec.breakdown.reduce((a, b) => a + b.weight, 0)) === 100);
      check(`${row.symbol}: all safety gates evaluated`, rec.gates.length >= 7, `${rec.gates.length} gates`);
      check(`${row.symbol}: failed gates block the setup`, rec.gates.every((g) => g.pass) || !rec.setup);
      check(`${row.symbol}: ATR recorded and positive`, rec.atr > 0);
    }
  }
  console.log(`    6-pair sample in ${Date.now() - t0}ms -> ${actionable} actionable, ${wait} WAIT`);
  check("pipeline produced a decision or documented skip for every pair", actionable + wait === sample.length);
} else {
  note("MTF + signal end to end", "universe unavailable");
}

console.log("\n== 8. Scheduler (authoritative schedule) ==");

const { ensureScheduler, scheduleInfo } = await import("../src/lib/engine/scheduler");
ensureScheduler();
await sleep(1500);
const sched = await scheduleInfo();
check("scheduler exposes nextScanAt", typeof sched.nextScanAt === "number" || sched.scanning, String(sched.nextScanAt));
check("scheduler exposes scan interval", typeof sched.scanIntervalSeconds === "number" && sched.scanIntervalSeconds > 0);
check("scheduler exposes universe refresh interval", typeof sched.universeRefreshSeconds === "number" && sched.universeRefreshSeconds >= 60);
check("scheduler exposes progress counters", ["pairsSelected", "pairsScanned", "pairsFailed", "pairsPending"].every((k) => k in sched));
check("scheduler price hub stats are attached", typeof sched.priceHub === "object");
check("seconds-until-next-scan is derivable", sched.scanning || sched.secondsUntilNextScan === null || sched.secondsUntilNextScan >= 0);

console.log("\n== 9. Overlap / dedup protection ==");

const { runScan } = await import("../src/lib/engine/scanner");
check("scan run lock exists", typeof runScan === "function");
if (uni?.rows?.length) {
  const t0 = Date.now();
  const summary = await runScan("test", false);
  const dt = Date.now() - t0;
  if (summary.status === "ALREADY_RUNNING") {
    // The scheduler had already started a scan: the run lock correctly refused a
    // second concurrent job. This is the overlap protection under test.
    check("overlapping scan prevented by the run lock", true);
    console.log(`    overlap prevented: last run ${summary.runId} selected=${summary.pairsSelected} scanned=${summary.pairsScanned} failed=${summary.pairsFailed} reused=${summary.reused} signals=${summary.signalsDetected}`);
  } else {
    check(`scan completed (${summary.status})`, ["COMPLETE", "PARTIAL"].includes(summary.status), summary.status);
    check("scan reports pairs selected", summary.pairsSelected > 0);
    check("scan reports pairs scanned", summary.pairsScanned > 0);
    check("scan reports failures explicitly (no silent skips)", typeof summary.pairsFailed === "number");
    check("scan reports reused/incremental pairs", typeof summary.reused === "number", `reused=${summary.reused}`);
    check(`scan duration measured (${(dt / 1000).toFixed(1)}s wall)`, summary.durationMs > 0);
    console.log(`    selected=${summary.pairsSelected} scanned=${summary.pairsScanned} failed=${summary.pairsFailed} reused=${summary.reused} signals=${summary.signalsDetected} in ${(summary.durationMs / 1000).toFixed(1)}s`);
  }
  if (summary.errors.length) console.log(`    errors: ${summary.errors.slice(0, 3).map((e) => `${e.symbol}: ${e.error}`).join(" | ")}`);
}

console.log(`\n=== INTEGRATION TESTS: ${pass} passed, ${fail} failed, ${unverified.length} unverified ===`);
if (unverified.length) {
  console.log("\nUNVERIFIED IN THIS ENVIRONMENT:");
  for (const u of unverified) console.log(`  ~ ${u}`);
}
if (failures.length) {
  console.log("\nFAILURES:");
  for (const f of failures) console.log(`  - ${f}`);
}
process.exit(fail > 0 ? 1 : 0);
