/**
 * Live data tests against the active exchange (Pionex where Binance is blocked) and the
 * database. Run: npm run test:integration
 */
import "dotenv/config";
process.env.DISABLE_SCHEDULER = "1";
import { TF_MS } from "../src/lib/config";
import { getCandles } from "../src/lib/engine/candles";
import { analyzeMultiTimeframe } from "../src/lib/engine/mtf";
import { getEffectiveSettings } from "../src/lib/engine/presets";
import { runBacktestForSymbol } from "../src/lib/engine/backtest";
import { decideSignal } from "../src/lib/engine/signal";
import { refreshUniverse } from "../src/lib/engine/universe";
import { getRegistry } from "../src/lib/providers/registry";
import { livePrices, priceHubStats, setDesiredSymbols, startPriceHub, tickPriceHub } from "../src/lib/stream/priceHub";

let pass = 0;
const failures: string[] = [];
function check(name: string, ok: boolean, detail: unknown = "") {
  if (ok) pass++;
  else failures.push(name);
  console.log(`${ok ? "  ok  " : " FAIL "} ${name}${ok || detail === "" ? "" : ` -> ${JSON.stringify(detail)}`}`);
}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

const settings = await getEffectiveSettings();
const reg = await getRegistry();
console.log(`Exchange: ${reg.active.id} (${reg.activeStatus})`);
check("Binance is in use, or a reported replacement is", reg.active.id === "BINANCE" ? !reg.failover : reg.failover && reg.activeStatus === "ACTIVE_FALLBACK", reg.active.id);

console.log("Pairs");
const uni = await refreshUniverse(settings);
check(`pairs found (${uni.rows.length})`, uni.rows.length > 0);
check("ranked by turnover", uni.rows.every((r, i) => i === 0 || uni.rows[i - 1].turnover24h >= r.turnover24h));
check("every pair meets the minimum turnover", uni.rows.every((r) => r.turnover24h >= settings.minTurnover24hUsd));
check("every pair comes from the active exchange", uni.rows.every((r) => r.provider === reg.active.id));

console.log("Candles");
const symbol = uni.rows[0].symbol;
for (const tf of ["15m", "1h", "4h", "1d"] as const) {
  const { candles } = await getCandles(symbol, tf, 499);
  const step = TF_MS[tf];
  check(`${symbol} ${tf}: ${candles.length} closed candles, evenly spaced, consistent`,
    candles.length > 100 &&
    candles.every((c, i) => i === 0 || c.openTimeMs - candles[i - 1].openTimeMs === step) &&
    candles.every((c) => c.high >= Math.max(c.open, c.close) && c.low <= Math.min(c.open, c.close)) &&
    candles[candles.length - 1].closeTimeMs <= Date.now());
}
const again = await getCandles(symbol, "1h", 499);
check("a repeat read makes no exchange request", again.apiCalls === 0, again.apiCalls);
{
  // As if the newest candle had closed a moment ago. A mark on an old candle shows where the rest came from.
  const cache = (globalThis as unknown as { __candleCache: Map<string, { candles: Array<{ openTimeMs: number; volume: number }> }> }).__candleCache;
  const held = [...cache].find(([k]) => k.endsWith(`:${symbol}:1h:499`))![1];
  const older = again.candles[0].openTimeMs - TF_MS["1h"];
  held.candles = [{ ...again.candles[0], openTimeMs: older }, ...again.candles.slice(0, -1).map((c, i) => (i === 100 ? { ...c, volume: -1 } : c))];
  const next = await getCandles(symbol, "1h", 499);
  // Where an hour is its four quarters, it is put together from the ones in memory without a request, and equals the exchange's own.
  const [mine, theirs] = [next.candles.at(-1)!, again.candles.at(-1)!];
  check("a new candle equals the one of the exchange", mine.open === theirs.open && mine.high === theirs.high && mine.low === theirs.low && mine.close === theirs.close && Math.abs(mine.volume - theirs.volume) <= 1e-6 * theirs.volume, [mine, theirs, next.source]);
  check("a new candle is added to the ones in memory", next.apiCalls <= 1 && next.gaps === 0 && !next.stale && next.candles.length === 499 && next.candles.some((c) => c.volume === -1) && next.candles.at(-1)!.openTimeMs === again.candles.at(-1)!.openTimeMs, [next.apiCalls, next.candles.length]);
  held.candles = again.candles.filter((_, i) => i !== 200);
  cache.forEach((v) => { if (v.candles.some((c) => c.volume === -1)) v.candles = again.candles.filter((_, i) => i !== 200 && i !== 498); });
  const healed = await getCandles(symbol, "1h", 499);
  check("a hole in memory is filled again", healed.gaps === 0 && healed.candles.length === 499 && healed.candles.every((c) => c.volume >= 0), [healed.gaps, healed.candles.length]);
}

console.log("Live prices");
setDesiredSymbols(uni.rows.map((r) => r.symbol));
startPriceHub(uni.rows.map((r) => r.symbol));
await sleep(6_500);
tickPriceHub();
await sleep(1_500);
const hub = priceHubStats();
check(`prices arrive from ${hub.provider}`, hub.messages > 0 && hub.provider === reg.active.id, hub);
check("prices are fresh", [...livePrices().values()].some((p) => Date.now() - p.updatedAt < 15_000));

console.log("Decisions");
for (const row of uni.rows.slice(0, 6)) {
  const mtf = await analyzeMultiTimeframe(row.symbol, settings, {});
  const d = decideSignal(row.symbol, mtf, settings, { symbol: row.symbol, tickSize: row.tickSize, pricePrecision: row.pricePrecision });
  const r = d.recommended;
  check(`${row.symbol}: ${d.action}, only closed candles, reasons given`, mtf.rows.every((x) => x.closeTimeMs <= Date.now()) && d.explanation.length > 0);
  if (r && r.stopLoss !== null) check(`${row.symbol}: stop and targets are on the right sides`, r.direction === "LONG" ? r.stopLoss! < r.entryPrice && r.tp1 < r.tp2 && r.tp2 < r.tp3 : r.stopLoss! > r.entryPrice && r.tp1 > r.tp2 && r.tp2 > r.tp3);
}

console.log("Backtest");
const bt = await runBacktestForSymbol(symbol, settings, { entryTf: "1h", periodDays: 30, persist: false });
check(`${symbol} 1h over 30 days: ${bt?.run.trades.length ?? 0} trades`, Boolean(bt?.sufficientData), bt);

console.log(`\n${pass} passed, ${failures.length} failed`);
process.exit(failures.length ? 1 : 0);
