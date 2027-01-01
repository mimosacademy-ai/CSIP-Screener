import "./env.mts";
import { spawnSync } from "node:child_process";
import { suite } from "./v3-helpers.mts";
import { TF_MS } from "../src/lib/config";
import { binanceInternal } from "../src/lib/providers/binance";
import { bybitProvider } from "../src/lib/providers/bybit";
import { executableQuantity } from "../src/lib/providers/linearIntegrity";
import { levels } from "../src/lib/providers/flow";
import { configureGovernor, governedFetchJson, resetGovernor } from "../src/lib/providers/v3Governor";
import { pauseFor, RateLimitedError, resetLimits } from "../src/lib/providers/http";
import { CANDLE_FEEDS } from "../src/lib/stream/candleFeeds";
import { drainableTask, heartbeatReady } from "../src/lib/engine/drainableTask";

const t = suite("V3.2 exchange and worker reliability");
const step = TF_MS["1h"];
const forming = Math.floor(Date.now() / step) * step;
const symbol = "1000PEPEUSDT";
const native = (open: number) => [open, "1", "3", "1", "2", "4", open + step - 1, "8"];
const bybit = (open: number) => [String(open), "1", "3", "1", "2", "4", "8"];
const mock = (x: unknown) => new Response(JSON.stringify(x), { status: 200 });
const realFetch = globalThis.fetch;
try {
  const requests: URL[] = [];
  globalThis.fetch = async (url) => {
    const u = new URL(String(url)); requests.push(u);
    if (u.pathname.endsWith("exchangeInfo")) return mock({ symbols: [{ symbol, baseAsset: "1000PEPE", status: "TRADING", quoteAsset: "USDT", contractType: "PERPETUAL", filters: [
      { filterType: "PRICE_FILTER", tickSize: "0.00001" }, { filterType: "MARKET_LOT_SIZE", stepSize: "5", minQty: "5", maxQty: "100" }, { filterType: "MIN_NOTIONAL", notional: "10" },
    ] }] });
    if (u.pathname.endsWith("instruments-info")) return mock({ retCode: 0, result: { list: [{ symbol, baseCoin: "1000PEPE", status: "Trading", quoteCoin: "USDT", contractType: "LinearPerpetual", priceFilter: { tickSize: "0.001" }, lotSizeFilter: { qtyStep: "2", minOrderQty: "2", maxMktOrderQty: "20", minNotionalValue: "5" } }] } });
    if (u.pathname.endsWith("/klines")) return mock([native(forming - 2 * step + 1), native(forming - step), native(forming)]);
    if (u.pathname.endsWith("/kline")) return mock({ retCode: 0, result: { list: [bybit(forming), bybit(forming - step), bybit(forming - 2 * step + 1), bybit(forming - 3 * step).slice(0, 6)] } });
    throw new Error(`Unexpected mock path: ${u.pathname}`);
  };
  const [b] = await binanceInternal.restInstruments();
  const [y] = await bybitProvider.listInstruments();
  t.check("native symbol keeps the multiplier on both exchanges", [b, y].every((i) => i.symbol === symbol && i.providerSymbol === symbol));
  t.check("venue-specific tick and market lot metadata are read from native filters", b.tickSize === 0.00001 && b.quantityRules?.step === 5 && y.tickSize === 0.001 && y.quantityRules?.step === 2);
  t.check("quantity rounds down and observes maximum", executableQuantity(8, 2, b.quantityRules) === 5 && executableQuantity(21, 3, y.quantityRules) === 20);
  t.check("quantity never rounds up to meet minimum or invents rules", executableQuantity(6, 1, b.quantityRules) === null && executableQuantity(20, 10, undefined) === null);
  const args = { symbol, tf: "1h" as const, limit: 5, endMs: forming + step - 1 };
  for (const ask of [binanceInternal.restKlines, bybitProvider.getKlines]) {
    const rows = await ask(args);
    const req = requests.at(-1)!;
    t.check(`${req.pathname}: requests only finished UTC buckets`, Number(req.searchParams.get("endTime") ?? req.searchParams.get("end")) === forming - step && req.searchParams.get("symbol") === symbol);
    t.check(`${req.pathname}: refuses forming, malformed and off-grid bars`, rows.length === 1 && rows[0].openTimeMs === forming - step);
  }
  const badConfirm = JSON.stringify({ topic: `kline.15.${symbol}`, data: [{ interval: "15", start: forming, confirm: "false" }] });
  t.check("a truthy string cannot confirm a WebSocket candle", CANDLE_FEEDS.BYBIT.read(badConfirm).length === 0);
  t.check("missing and malformed order book levels are unavailable", levels(undefined).length === 0 && levels([["Infinity", "1"], ["1", "Infinity"]]).length === 0);

  resetLimits(); resetGovernor();
  const gov = configureGovernor({ base429CooldownMs: 1_000, jitter: 0 });
  let hits = 0;
  const resetAt = Date.now() + 60_000;
  globalThis.fetch = async () => { hits++; return new Response('{"retCode":10006}', { headers: { "x-bapi-limit-reset-timestamp": String(resetAt) } }); };
  const ask = () => governedFetchJson({ exchange: "BYBIT", endpoint: "tickers", host: "https://api.bybit.com", path: "/v5/market/tickers" }).catch((e: unknown) => e);
  const error = await ask();
  await ask();
  t.check("Bybit HTTP 200 throttling starts a shared cooldown without a retry", error instanceof RateLimitedError && hits === 1);
  t.check("governor converts retry timestamp to delay instead of pausing for a day", gov.state("BYBIT").cooldownUntilMs >= resetAt && gov.state("BYBIT").cooldownUntilMs < resetAt + 5_000);
  const systemNow = Date.now;
  const afterCooldown = gov.state("BYBIT").cooldownUntilMs + 10_000;
  try {
    Date.now = () => afterCooldown;
    globalThis.fetch = async () => { hits++; return mock({ retCode: 0 }); };
    const resumed = await ask();
    t.check("the first healthy request after cooldown reopens the Bybit data path",
      !(resumed instanceof Error) && hits === 2 && gov.state("BYBIT").circuit === "CLOSED", resumed);
  } finally { Date.now = systemNow; }
  const at = 1_800_000_000_000;
  t.check("Retry-After supports an HTTP date", pauseFor(429, new Date(at + 30_000).toUTCString(), "", 0, at) === 31_000);
} finally {
  globalThis.fetch = realFetch;
  resetLimits(); resetGovernor();
}

{
  const task = drainableTask();
  let release!: () => void;
  const wait = new Promise<void>((resolve) => { release = resolve; });
  let calls = 0, drained = false;
  const run = () => task.run(async () => { calls++; await wait; });
  const first = run();
  t.check("overlapping ticks share one in-flight task", first === run());
  const stop = task.stop().then(() => { drained = true; });
  await Promise.resolve();
  t.check("shutdown waits for in-flight work", calls === 1 && !drained);
  release(); await stop; await run();
  t.check("shutdown accepts no new work", drained && calls === 1);
  t.check("missing, future and stale heartbeats fail readiness", !heartbeatReady(null, 100, 10) && !heartbeatReady(101, 100, 10) && !heartbeatReady(79, 100, 10) && heartbeatReady(90, 100, 10));
}

{
  const scan = drainableTask();
  const monitor = drainableTask();
  let failScan!: (error: Error) => void;
  const failure = new Promise<void>((_, reject) => { failScan = reject; });
  const scans = scan.run(() => failure).catch((error: Error) => error.message);
  let monitoring = 0;
  const tick = () => monitor.run(async () => { monitoring++; });
  await tick();
  t.check("the monitor lane can complete while the scan lane is in flight", monitoring === 1);
  failScan(new Error("injected scan failure"));
  t.check("a scan lane failure reaches the supervisor", await scans === "injected scan failure");
  let recovered = false;
  await Promise.all([scan.run(async () => { recovered = true; }), tick()]);
  t.check("after a scan task fails both lanes can run again", recovered && monitoring === 2);
  await Promise.all([scan.stop(), monitor.stop()]);
}

{
  // Only synthetic loopback configuration: neither inherited DB settings nor
  // .env files are visible to the child. The correct guard rejects before I/O.
  const child = spawnSync(process.execPath, ["--import", "tsx", "scripts/v3-worker.mts"], {
    encoding: "utf8", timeout: 15_000,
    env: {
      ...(process.env.SystemRoot ? { SystemRoot: process.env.SystemRoot } : {}),
      DOTENV_CONFIG_PATH: "tests/fixtures/no-staging-worker-dotenv",
      DATABASE_URL: "postgresql://unused@127.0.0.1:1/unused_test",
      APP_DATABASE_URL: "postgresql://unused@localhost:1/unused_test",
      V3_DATABASE_HOST: "127.0.0.1", V3_WORKER_ROLE: "monitor",
    },
  });
  t.check("worker rejects an unpinned effective APP_DATABASE_URL before startup",
    child.status === 1 && child.stdout.includes('"event":"database-host-mismatch"') && !child.stdout.includes('"event":"worker-started"'),
    { status: child.status, stdout: child.stdout, stderr: child.stderr });
}

t.done();
