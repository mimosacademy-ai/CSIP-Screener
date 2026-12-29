/** Every exchange that may take over, asked for real data. An exchange that refuses this location is named and skipped. Run: npm run test:sources */
import "./env.mts";

process.env.NODE_USE_ENV_PROXY ??= "1";
const { providerById } = await import("../src/lib/providers/registry");
const { EXCHANGES, TF_MS } = await import("../src/lib/config");
const { counters } = await import("../src/lib/metrics");

let passed = 0, failed = 0;
const lines: string[] = [];
const skipped: string[] = [];
await Promise.all(EXCHANGES.map(async (id) => {
  const p = providerById(id)!;
  const check = (label: string, ok: boolean, detail: unknown = "") => {
    if (ok) passed++;
    else failed++;
    lines.push(`${ok ? "  ok  " : " FAIL "} ${id}: ${label}${ok || detail === "" ? "" : ` -> ${JSON.stringify(detail)}`}`);
  };
  try {
    const [list, tickers, spreads] = await Promise.all([p.listInstruments(), p.listTickers(), p.listSpreads!()]);
    const btc = list.find((x) => x.symbol === "BTCUSDT");
    const t = tickers.find((x) => x.symbol === "BTCUSDT")!;
    check(`lists ${list.length} pairs, each once, with a price step`, list.length > 100 && Boolean(btc) && new Set(list.map((x) => x.symbol)).size === list.length && list.every((x) => x.tickSize > 0 && x.pricePrecision >= 0));
    check(`turnover fits price and volume (${Math.round(t.turnover24h / 1e6)} million)`, t.lastPrice > 0 && Math.abs(t.turnover24h / (t.volume24h * t.lastPrice) - 1) < 0.1, t);
    check("the spread of BTC is below 0.05%", (spreads.get("BTCUSDT") ?? 1) < 0.05, spreads.get("BTCUSDT"));
    for (const tf of ["15m", "1h", "4h", "1d"] as const) {
      const now = Date.now();
      // The question a scan asks.
      const c = await p.getKlines({ symbol: "BTCUSDT", tf, startMs: Math.floor(now / TF_MS[tf]) * TF_MS[tf] - 499 * TF_MS[tf], limit: 500 });
      const even = c.every((x, i) => i === 0 || x.openTimeMs - c[i - 1].openTimeMs === TF_MS[tf]);
      const closed = c.filter((x) => x.closeTimeMs < now);
      check(`${closed.length} closed ${tf} candles, even, on UTC time, up to now`, closed.length === 499 && even && c.every((x) => x.openTimeMs % TF_MS[tf] === 0) && now - closed.at(-1)!.closeTimeMs < TF_MS[tf] + 5000, [c.length, even, new Date(c.at(-1)?.openTimeMs ?? 0)]);
      const mid = closed.at(-2)!;
      check(`${tf} volume is in coins`, mid.volume > 0 && Math.abs(mid.turnover / (mid.volume * mid.close) - 1) < 0.1, mid);
    }
    const end = Date.now() - 60 * 86_400_000;
    const old = await p.getKlines({ symbol: "BTCUSDT", tf: "1h", endMs: end, limit: 450 });
    check("older candles can be read for a backtest", old.length === 450 && old.at(-1)!.openTimeMs <= end && end - old.at(-1)!.openTimeMs < TF_MS["1h"] && old.every((x, i) => i === 0 || x.openTimeMs - old[i - 1].openTimeMs === TF_MS["1h"]), [old.length, end - (old.at(-1)?.openTimeMs ?? 0)]);
    const f = await p.getFlow!("BTCUSDT");
    check(`order book (${Math.round((f.depthUsd ?? 0) / 1000)} thousand near the price), funding, open interest ${f.openInterestUsd === null ? "not given" : `${Math.round(f.openInterestUsd / 1e6)} million`}`, (f.depthUsd ?? 0) > 100_000 && f.spreadPct !== null && f.spreadPct < 0.05 && f.fundingRate !== null && Math.abs(f.fundingRate) < 0.02 && f.exchange === id, f);
  } catch (e) {
    const m = (e as Error).message.replace(/\s+/g, " ").slice(0, 160);
    if (/HTTP (403|451)/.test(m)) skipped.push(`${id}: ${m}`);
    else check("answers", false, m);
  }
}));
console.log(lines.sort().join("\n"));
for (const s of skipped) console.log(`  skipped, refuses this location: ${s}`);
console.log(`\n${passed} passed, ${failed} failed, ${skipped.length} exchanges not checked, ${counters.requests} requests`);
process.exit(failed ? 1 : 0);
