/** Reuse of readings, what is sent to the browser, and coverage. No network and no database. Run: npm run test:infra */
import "./env.mts";
import { isDeepStrictEqual } from "node:util";
import type { Candle } from "../src/lib/providers/types";
import type { LivePricePoint } from "../src/lib/stream/priceHub";
import type { LivePrice } from "../src/lib/stream/priceStore";

const { clearFrames, fingerprint, frameOf } = await import("../src/lib/engine/frame");
const { DEFAULT_SETTINGS } = await import("../src/lib/config");
const { counters, coverage } = await import("../src/lib/metrics");
const { eventStream, nothingSent, priceFrame, sharedFeed } = await import("../src/lib/stream/feed");
const { applyFrame } = await import("../src/lib/stream/priceStore");
const { forgetAnswers, sharedAnswer } = await import("../src/lib/answers");
const { whileVisible } = await import("../src/lib/visible");

let passed = 0, failed = 0;
function check(label: string, ok: boolean, detail: unknown = "") {
  if (ok) passed++;
  else failed++;
  console.log(`${ok ? "  ok  " : " FAIL "} ${label}${ok || detail === "" ? "" : ` -> ${JSON.stringify(detail)}`}`);
}
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

console.log("Readings are reused only when nothing changed");
{
  let seed = 7;
  const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  const STEP = 900_000;
  const all: Candle[] = [];
  for (let i = 0, p = 100; i < 560; i++) {
    const open = p;
    p *= 1 + (rnd() - 0.5) * 0.02;
    all.push({ openTimeMs: i * STEP, closeTimeMs: (i + 1) * STEP - 1, open, close: p, high: Math.max(open, p) * (1 + rnd() * 0.004), low: Math.min(open, p) * (1 - rnd() * 0.004), volume: 1000 * rnd(), turnover: 0 });
  }
  const at = (n: number) => all.slice(n - 499, n);
  const s = DEFAULT_SETTINGS;
  const count = () => [counters.analysesComputed, counters.analysesReused];

  const first = frameOf("BYBIT", "AUSDT", "15m", at(499), s);
  const [computed] = count();
  check("the same candles in another array are recognised", frameOf("BYBIT", "AUSDT", "15m", at(499).map((c) => ({ ...c })), structuredClone(s)) === first && count()[0] === computed);
  const second = frameOf("BYBIT", "AUSDT", "15m", at(500), s);
  check("a new candle is computed", second !== first && second.closeTimeMs === at(500)[498].closeTimeMs);
  const revised = at(500).map((c, i) => (i === 498 ? { ...c, close: c.close * 1.0001 } : c));
  check("so is a corrected candle with the same time", frameOf("BYBIT", "AUSDT", "15m", revised, s).close === revised[498].close);
  const before = count()[0];
  frameOf("BINANCE", "AUSDT", "15m", revised, s);
  frameOf("BINANCE", "AUSDT", "15m", revised, { ...s, slAtrBuffer: s.slAtrBuffer + 0.1 });
  check("another exchange or another setting is computed", count()[0] === before + 2, count());

  // The reused path and a cold start must agree on every candle, or a scan would depend on when the server started.
  let same = true;
  for (let n = 499; n <= 560; n++) {
    const warm = frameOf("BYBIT", "BUSDT", "15m", at(n), s);
    const again = frameOf("BYBIT", "BUSDT", "15m", at(n), s);
    clearFrames();
    const cold = frameOf("BYBIT", "BUSDT", "15m", at(n), s);
    same &&= warm === again && isDeepStrictEqual(warm, cold);
  }
  check("reused and fresh readings are identical over 62 candles", same);
  const prints = new Set<string>();
  for (let i = 0; i < 499; i++) for (const k of ["open", "high", "low", "close", "volume"] as const) {
    const c = at(499).slice();
    c[i] = { ...c[i], [k]: c[i][k] + 1e-9 * (c[i][k] || 1) };
    prints.add(fingerprint(c));
  }
  check("a tiny change to any one value gives another fingerprint", prints.size === 499 * 5 && !prints.has(fingerprint(at(499))), prints.size);
}

console.log("Prices sent to the browser");
{
  const T = 1_798_000_000_000;
  const pt = (symbol: string, price: number, updatedAt: number): [string, LivePricePoint] => [symbol, { symbol, price, prevPrice: price, direction: "FLAT", updatedAt, provider: "BYBIT" }];
  const sent = nothingSent();
  const page = new Map<string, LivePrice>();
  const send = (points: Array<[string, LivePricePoint]>, now: number, provider = "BYBIT") => {
    const f = priceFrame(sent, new Map(points), provider, now, 25_000);
    const dirty = new Set<string>();
    if (f) applyFrame(page, JSON.parse(JSON.stringify(f)), now, dirty);
    return { f, dirty: [...dirty].sort().join() };
  };
  check("the first frame holds every price", send([pt("A", 1, T), pt("B", 2, T)], T).f?.rows.length === 2);
  const next = send([pt("A", 1.1, T + 2000), pt("B", 2, T + 2000)], T + 2000);
  check("then only what changed", next.f?.rows.length === 1 && next.dirty === "A" && page.get("A")!.direction === "UP" && page.get("A")!.prevPrice === 1, next);
  check("an unchanged price is still confirmed", page.get("B")!.updatedAt === T + 2000 && !page.get("B")!.stale);
  check("nothing new, nothing sent", send([pt("A", 1.1, T + 4000), pt("B", 2, T + 4000)], T + 4000).f === null);
  check("until ten seconds have passed", send([pt("A", 1.1, T + 12_000), pt("B", 2, T + 12_000)], T + 12_000).f?.rows.length === 0 && page.get("A")!.updatedAt === T + 12_000);
  const old = send([pt("A", 1.1, T + 40_000), pt("B", 2, T + 12_000)], T + 40_000);
  check("a price the server lost is marked old at once", old.f?.old?.join() === "B" && page.get("B")!.stale && !page.get("A")!.stale && T + 40_000 - page.get("B")!.updatedAt > 30_000, old);
  send([pt("A", 1.1, T + 52_000), pt("B", 2, T + 12_000)], T + 52_000);
  check("and is never refreshed by later frames", page.get("B")!.stale && T + 52_000 - page.get("B")!.updatedAt > 30_000);
  check("a dead feed is not confirmed as current", (send([pt("A", 1.1, T + 52_000), pt("B", 2, T + 12_000)], T + 90_000).f?.old?.length ?? 0) === 2 && send([pt("A", 1.1, T + 52_000), pt("B", 2, T + 12_000)], T + 110_000).f === null);
  check("it comes back with its next price", !send([pt("A", 1.1, T + 111_000), pt("B", 2, T + 111_000)], T + 112_000).f?.old && !page.get("B")!.stale);
  check("a pair that left the list grows old", send([pt("A", 1.2, T + 114_000)], T + 114_000).f?.old?.join() === "B" && page.get("B")!.stale);
  send([["A", { ...pt("A", 1.3, T + 116_000)[1], provider: "BINANCE" }]], T + 116_000, "BINANCE");
  check("another exchange replaces every price", page.size === 1 && page.get("A")!.provider === "BINANCE");
}

console.log("One reading for all pages");
{
  let reads = 0;
  let value = 1;
  const listen = sharedFeed("test", 20, async () => (reads++, { value }));
  const got: string[][] = [[], [], []];
  const stops = got.map((g) => listen((t) => g.push(t)));
  await wait(130);
  check("three pages cost one page's reads", reads > 2 && reads < 12, reads);
  check("an unchanged reading is sent once", got.every((g) => g.length === 1), got.map((g) => g.length));
  value = 2;
  await wait(50);
  check("a change reaches everyone", got.every((g) => g.at(-1) === '{"value":2}'));
  const late: string[] = [];
  const stopLate = listen((t) => late.push(t));
  check("a late page gets the latest at once", late[0] === '{"value":2}');
  for (const s of [...stops, stopLate]) s();
  const after = reads;
  await wait(60);
  check("no page, no reads", reads === after);

  const abort = new AbortController();
  let ended = 0;
  const res = eventStream(abort.signal, (send) => { send('{"a":1}', "progress"); return () => { ended++; }; });
  const reader = res.body!.getReader();
  const chunk = new TextDecoder().decode((await reader.read()).value);
  abort.abort();
  check("a stream is well formed and ends once", chunk === 'event: progress\ndata: {"a":1}\n\n' && (await reader.read()).done === true && ended === 1, [chunk, ended]);
}

console.log("Shared answers");
{
  let works = 0;
  const T = 1_000_000;
  const ask = (at: number, fail = false) => sharedAnswer("q", async () => { works++; if (fail) throw new Error("down"); return works; }, at);
  const many = await Promise.all(Array.from({ length: 20 }, () => ask(T)));
  check("twenty pages at once are one piece of work", works === 1 && many.every((v) => v === 1));
  check("after five seconds it is done again", (await ask(T + 4_999)) === 1 && (await ask(T + 5_000)) === 2);
  forgetAnswers();
  check("a finished scan makes the next answer new", (await ask(T + 5_001)) === 3);
  await ask(T + 20_000, true).catch(() => null);
  check("a failure is not kept", (await ask(T + 20_001)) === 5);
}

console.log("Background tabs");
{
  const page = { hidden: false, f: () => {}, addEventListener(_: string, f: () => void) { this.f = f; }, removeEventListener() { this.f = () => {}; } };
  const show = (hidden: boolean) => { page.hidden = hidden; page.f(); };
  let on = 0, starts = 0;
  const end = whileVisible(() => { on++; starts++; return () => { on--; }; }, page as never, 30);
  show(true); await wait(5); show(false); await wait(50);
  check("a short look away changes nothing", on === 1 && starts === 1);
  show(true); await wait(50);
  check("a hidden page stops", on === 0);
  show(false);
  check("and starts again when it is seen", on === 1 && starts === 2);
  end(); show(false);
  check("a closed page stays closed", on === 0 && starts === 2);
}

console.log("Coverage");
console.log("Old prices are counted only for the pairs in use");
{
  const { livePrices, priceHubStats, setDesiredSymbols, watchPairs, wantedPrices } = await import("../src/lib/stream/priceHub");
  const put = (symbol: string, age: number) => livePrices().set(symbol, { symbol, price: 1, prevPrice: 1, direction: "FLAT", updatedAt: Date.now() - age, provider: "TEST" });
  put("AAAUSDT", 0); put("BBBUSDT", 0);
  for (let i = 0; i < 900; i++) put(`X${i}USDT`, 600_000);
  setDesiredSymbols(["AAAUSDT", "BBBUSDT", "CCCUSDT"]);
  const live = priceHubStats();
  check("pairs nobody follows are left out", live.symbols === 2 && live.staleSymbols === 0 && live.desired === 3, live);
  put("BBBUSDT", 60_000);
  check("one that is followed still shows as old", priceHubStats().staleSymbols === 1);
  put("OLDUSDT", 0);
  const [one, two] = [watchPairs(["OLDUSDT"]), watchPairs(["OLDUSDT"])];
  setDesiredSymbols(["AAAUSDT"]);
  one(); one();
  check("a pair an open page needs stays after a new scan and while one page remains", wantedPrices().has("OLDUSDT") && priceHubStats().desired === 2);
  two();
  check("and ends with the last page", !wantedPrices().has("OLDUSDT") && priceHubStats().desired === 1);
  watchPairs(["OLDUSDT"]);
  setDesiredSymbols([]);
  check("an empty list still means every pair", priceHubStats().desired === 0);
  livePrices().clear();
}

console.log("The database address");
{
  const { databaseUrl, databaseHost, databaseConnection } = await import("../src/db/url");
  const aiven = "postgres://u:p@pg-1.g.aivencloud.com:1/defaultdb";
  check("its own name wins over the host's", databaseUrl({ DATABASE_URL: "postgres://u:p@dpg-abc-a/db", APP_DATABASE_URL: `${aiven}?sslmode=require` }) === `${aiven}?sslmode=no-verify`);
  check("an empty value does not count", databaseUrl({ DATABASE_URL: "postgres://a/b", APP_DATABASE_URL: " " }) === "postgres://a/b");
  check("other addresses are left alone", databaseUrl({ DATABASE_URL: "postgres://u:p@db.example.com/b?sslmode=require" }) === "postgres://u:p@db.example.com/b?sslmode=require");
  check("other parameters are kept", databaseUrl({ DATABASE_URL: `${aiven}?sslmode=require&x=1` }) === `${aiven}?sslmode=no-verify&x=1`);
  const checked = databaseConnection({ DATABASE_URL: `${aiven}?sslmode=require&x=1`, DATABASE_CA: "-----BEGIN\\nA" });
  check("with the authority's certificate the server is checked", checked?.ssl?.rejectUnauthorized === true && checked.ssl.ca === "-----BEGIN\nA" && !checked.connectionString.includes("sslmode") && checked.connectionString.includes("x=1"), checked);
  check("without it nothing changes", databaseConnection({ DATABASE_URL: `${aiven}?sslmode=require` })?.ssl === undefined && databaseConnection({}) === undefined);
  check("the host is named without the address", databaseHost(aiven) === "aiven" && databaseHost("postgres://u:p@dpg-abc-a/db") === "render" && databaseHost("postgres://localhost/x") === "other" && databaseHost(undefined as never) !== undefined);
}

check("a server that slept shows it", coverage(12, 3 * 3_600_000, 300).pct === 33 && coverage(288, 86_400_000, 300).pct === 100);
check("extra manual scans do not hide a gap above 100", coverage(400, 86_400_000, 300).pct === 100 && coverage(0, 1000, 300).expected === 1);

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
