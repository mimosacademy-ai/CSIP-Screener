/** Request limits, what a contract follows, and the plain-language decision. No network and no database. Run: npm run test:data */
import "./env.mts";
import { copyFileSync, mkdtempSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

const { fetchJson, pauseFor, RateLimitedError, resetLimits } = await import("../src/lib/providers/http");
const { binanceMarket } = await import("../src/lib/providers/binance");
const { bybitMarket } = await import("../src/lib/providers/bybit");
const { returnAfterMs } = await import("../src/lib/providers/registry");
const { withSide } = await import("../src/lib/indicators/side");
const { evidenceMs, evidenceEn, EVIDENCE } = await import("../src/lib/evidence");
const { STRATEGY_VERSION } = await import("../src/lib/config");
const { decide, explain, profitAtFirstTarget, timeLeft, trackRecord } = await import("../src/lib/plain");
const { positionSize } = await import("../src/lib/engine/trade");
const { sanitizeSettingsPatch } = await import("../src/lib/settings-validator");

let passed = 0, failed = 0;
function check(label: string, ok: boolean, detail: unknown = "") {
  if (ok) passed++;
  else failed++;
  console.log(`${ok ? "  ok  " : " FAIL "} ${label}${ok || detail === "" ? "" : ` -> ${JSON.stringify(detail)}`}`);
}

console.log("Request limits");
{
  const now = 1_798_000_000_000;
  check("Retry-After is followed", pauseFor(418, "120", "", 0, now) === 121_000);
  check("so is the end of a ban named in the text", pauseFor(418, null, `IP banned until ${now + 600_000}. Please use the websocket`, 0, now) === 601_000);
  check("a ban without a time is five minutes", pauseFor(418, null, "", 0, now) === 300_000);
  check("Bybit's ban is ten", pauseFor(403, null, "403, access too frequent", 0, now) === 600_000);
  check("a country block is not a limit", pauseFor(403, null, "CloudFront: block access from your country", 0, now) === null && pauseFor(451, null, "", 0, now) === null);
  check("repeated 429s wait longer", pauseFor(429, null, "", 0, now) === 5_000 && pauseFor(429, null, "", 3, now) === 40_000);

  let hits = 0;
  let answer: { status: number; headers: Record<string, string>; body: string } = { status: 418, headers: { "retry-after": "60" }, body: "{}" };
  const server = createServer((_, res) => { hits++; res.writeHead(answer.status, { "content-type": "application/json", ...answer.headers }).end(answer.body); });
  await new Promise<void>((r) => server.listen(0, r));
  const port = (server.address() as AddressInfo).port;
  const ask = (name: string, limitGroup?: string, retries = 3) => fetchJson({ host: `http://${name}:${port}`, limitGroup, path: "/", retries }).then(() => null, (e: Error) => e);
  const first = await ask("127.0.0.1", "one");
  check("a ban is not retried", hits === 1 && first instanceof RateLimitedError && /Paused until/.test(first.message), [hits, String(first)]);
  await ask("localhost", "one");
  check("nothing is sent to any host of that exchange while it lasts", hits === 1, hits);
  // Next.js loads the module once per bundle; a copied file gives a second instance here in the same way.
  const second = join(mkdtempSync(join(tmpdir(), "http-")), "http.mts");
  copyFileSync(new URL("../src/lib/providers/http.ts", import.meta.url), second);
  const copy = (await import(pathToFileURL(second).href)) as typeof import("../src/lib/providers/http");
  const viaCopy = await copy.fetchJson({ host: `http://127.0.0.1:${port}`, limitGroup: "one", path: "/", retries: 0 }).then(() => null, (e: Error) => e);
  check("a second copy of the module knows about the ban too", copy.fetchJson !== fetchJson && hits === 1 && /Paused until/.test(String(viaCopy)), [hits, String(viaCopy)]);
  answer = { status: 200, headers: {}, body: "{}" };
  check("another exchange is not affected", (await ask("127.0.0.1", "two")) === null && hits === 2);
  answer = { status: 429, headers: { "retry-after": "1" }, body: "{}" };
  setTimeout(() => { answer = { status: 200, headers: {}, body: "{}" }; }, 500);
  const t0 = Date.now();
  check("a short pause is waited out, then the answer arrives", (await ask("127.0.0.1", "three")) === null && Date.now() - t0 >= 1_900, Date.now() - t0);
  resetLimits();
  const { probeBinance, setBinanceWsHealth, getBinanceHealth, binancePaused } = await import("../src/lib/providers/binance");
  const realFetch = globalThis.fetch;
  let asked = 0;
  let banned = false;
  globalThis.fetch = (async (u: string) => { if (String(u).includes("/fapi/")) asked++; return banned ? new Response("{}", { status: 418, headers: { "retry-after": "600" } }) : new Response("[]"); }) as never;
  setBinanceWsHealth("UP");
  await probeBinance();
  check("a socket that opens does not stand in for a check of REST", getBinanceHealth().mode === "REST" && asked === 1, getBinanceHealth());
  banned = true;
  await fetchJson({ host: "https://fapi.binance.com", limitGroup: "Binance futures", path: "/fapi/v1/klines", retries: 0 }).catch(() => null);
  const after = asked;
  check("a ban ends the last good check at once, without another request", binancePaused() && (await probeBinance()).mode === "VISION" && asked === after, [getBinanceHealth(), asked, after]);
  globalThis.fetch = realFetch;
  resetLimits();
  server.close();
  check("a primary that keeps dropping out has to stay up longer", returnAfterMs(1) === 300_000 && returnAfterMs(3) === 1_200_000 && returnAfterMs(50) === 7_200_000);
}

console.log("What a contract follows");
check("Bybit names shares, funds and currencies", bybitMarket("SOXLUSDT", "ETF") === "stock" && bybitMarket("TSLAUSDT", "stock") === "stock" && bybitMarket("CLUSDT", "commodity") === "commodity" && bybitMarket("EURUSDUSDT", "forex") === "other");
check("its coins stay coins, whatever their name ends in", bybitMarket("BTCUSDT", "") === "crypto" && bybitMarket("NEWCOINXUSDT", "innovation") === "crypto");
check("Binance the same", binanceMarket("BTCUSDT", "COIN") === "crypto" && binanceMarket("TSLAUSDT", "EQUITY") === "stock" && binanceMarket("XAUUSDT", "COMMODITY") === "commodity");
check("tokenised gold is a commodity even when listed as a coin", binanceMarket("PAXGUSDT", "COIN") === "commodity" && bybitMarket("XAUTUSDT", "") === "commodity");
check("an unknown type is never taken for a coin", binanceMarket("ABCUSDT", "SOMETHING_NEW") === "other" && bybitMarket("ABCUSDT", "somethingNew") === "other");
check("the two new limits are accepted and bounded", JSON.stringify(sanitizeSettingsPatch({ maxMove24hPct: -5, minListingDays: 9999 })) === JSON.stringify({ patch: { maxMove24hPct: 0, minListingDays: 365 }, rejected: [] }));

console.log("One side per indicator");
check("MACD follows its signal line", withSide("macd", { direction: "BULLISH", macd: -2, signal: -1 }).direction === "BEARISH");
check("WaveTrend follows WT1 against WT2", withSide("vumanchu_wavetrend", { direction: "BULLISH", wt1: 10, wt2: 12 }).direction === "BEARISH");
check("a reading without values is left alone", withSide("ema200", { direction: "BULLISH" }).direction === "BULLISH" && withSide("macd", null) === null);

console.log("The decision");
{
  const now = Date.parse("2026-12-29T01:00:00Z");
  const long = { direction: "LONG", validity: "WAITING FOR ENTRY", entryStatus: "WAITING_FOR_ENTRY", price: 100, priceAgeMs: 2_000, zoneLow: 99.8, zoneHigh: 100.2, expiresAt: "2026-12-29T01:28:00Z" };
  const d = (x: object, o = { stale: false, sinceReadMs: 0 }, at = now) => decide({ ...long, ...x }, at, o);
  check("in the zone with a live price: says so, for practice only", d({}).verdict === "DALAM ZON");
  check("still so after the simulated account has gone in", d({ validity: "ACTIVE", entryStatus: "ACTIVE" }).verdict === "DALAM ZON");
  check("above the zone a long is not chased", d({ price: 101 }).verdict === "TUNGGU" && d({ price: 101 }).reason.includes("Jangan kejar"));
  check("nor a short below it", d({ direction: "SHORT", price: 99 }).reason.includes("Jangan kejar") && !d({ price: 99 }).reason.includes("Jangan kejar"));
  check("without a live price: wait", [d({ price: null }), d({ priceAgeMs: 70_000 }), d({}, { stale: true, sinceReadMs: 0 }), d({}, { stale: false, sinceReadMs: 90_000 })].every((x) => x.verdict === "TUNGGU"));
  check("once the window closes: leave it", d({}, undefined, now + 28 * 60_000).verdict === "LANGKAU");
  check("after TP1: leave it, even in the zone", d({ validity: "ACTIVE", entryStatus: "TP1_HIT" }).verdict === "LANGKAU");
  check("every ended signal: leave it", ["ENTRY MISSED", "EXPIRED", "INVALIDATED", "CANCELLED", "CLOSED"].every((validity) => d({ validity }).verdict === "LANGKAU"));
  check("a setup that was never published: leave it", d({ validity: null }).verdict === "LANGKAU");

  const gates = [{ name: "Ultimate SMC", pass: true, reason: "SELL on this candle" }, { name: "VuManChu Cipher B", pass: false, reason: "" }, { name: "Higher timeframes", pass: true, reason: "1H below EMA, 4H below EMA" }];
  const n = explain({ direction: "SHORT", gates, regime: "RANGING", btcAlignment: "AGAINST", costShare: 0.25 });
  check("only met conditions are given as reasons", n.reasons.length === 2 && n.reasons[1] === "Arah pada carta 1 jam dan 4 jam juga turun", n);
  check("cautions are shown beside them", n.cautions.length === 3 && n.cautions[2].includes("25%"), n);
  check("nothing recorded means nothing claimed", JSON.stringify(explain({ direction: "LONG", gates: null, regime: null, btcAlignment: null, costShare: null })) === '{"reasons":[],"cautions":[]}');
  check("being in the zone is never advice to go in", d({}).reason.includes("latihan sahaja"));
  check("the tested rules show their loss", evidenceMs("15m", "v6").includes("rugi purata 0.14 USDT") && evidenceEn("15m", "v6").includes("lost 0.14R"));
  check("anything else is called untested", evidenceMs("1h", "v6").includes("belum lulus") && evidenceEn("15m", "v6.2").includes("has not passed"));
  check("longer candles show their own result, and only for the tested rules", evidenceEn("1h", "v6").includes("lost 0.04R") && evidenceEn("4h", "v6").includes("can still be chance") && evidenceEn("4h", "v6.1").includes("has not passed"));
  check("the evidence is about the rules in use", EVIDENCE.version === STRATEGY_VERSION, "New rules need a new test. Update evidence.ts.");
  check("a short record is called too early", trackRecord({ trades: 0, averageR: null }).includes("belum terbukti") && trackRecord({ trades: 5, averageR: 2 }).includes("Perlu sekurang-kurangnya 20"));
  check("a losing record is called losing", trackRecord({ trades: 40, averageR: -0.06 }).includes("rugi 0.06 USDT"));
  const size = positionSize(1000, 0.5, 150, 147, 0.19);
  const gain = profitAtFirstTarget(size!.quantity, 150, 153, 0.19);
  check("the first target pays half the move less the costs", Math.abs(size!.quantity - 1.522) < 0.001 && Math.abs(gain - size!.quantity * (1.5 - 0.285)) < 1e-9, [size, gain]);
  check("time left reads naturally", timeLeft(30_000) === "kurang 1 minit" && timeLeft(28 * 60_000) === "28 minit" && timeLeft(125 * 60_000) === "2 jam 5 minit" && timeLeft(3_600_000) === "1 jam");
}

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
