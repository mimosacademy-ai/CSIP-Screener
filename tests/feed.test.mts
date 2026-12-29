/** The price feed: its address, order, reconnection, change of exchange and return, and the status of a card. No network and no database. Run: npm run test:feed */
import "./env.mts";

const { resetLimits } = await import("../src/lib/providers/http");
const { EXCHANGES } = await import("../src/lib/config");
const { feedState, pageState, sourceLabel } = await import("../src/lib/stream/status");
const { cardState, decimalsOf, distancePct, exact } = await import("../src/lib/card");
type CardInput = import("../src/lib/card").CardInput;

let passed = 0, failed = 0;
function check(label: string, ok: boolean, detail: unknown = "") {
  if (ok) passed++;
  else failed++;
  console.log(`${ok ? "  ok  " : " FAIL "} ${label}${ok || detail === "" ? "" : ` -> ${JSON.stringify(detail)}`}`);
}
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const g = globalThis as unknown as Record<string, unknown>;

console.log("What prices may be called");
{
  const at = (lastPriceAt: number | null, now: number, failover = false) => feedState({ now, lastPriceAt, sinceAt: 0, failover, staleMs: 25_000 });
  check("current prices are live", at(1000, 20_000) === "LIVE");
  check("from the backup they are called that", at(1000, 20_000, true) === "BACKUP ACTIVE");
  check("an interruption is a reconnection first", at(1000, 40_000) === "RECONNECTING" && at(null, 5_000) === "RECONNECTING");
  check("then the data is stale", at(1000, 90_000) === "STALE DATA" && at(1000, 90_000, true) === "STALE DATA");
  check("then nothing is connected", at(1000, 400_000) === "DISCONNECTED" && at(null, 90_000) === "DISCONNECTED");
  const page = (o: object) => pageState({ now: 100_000, server: "LIVE", linked: true, heardAt: 95_000, sinceAt: 0, staleMs: 30_000, ...o });
  check("a page repeats the server while it hears it", page({}) === "LIVE" && page({ server: "STALE DATA" }) === "STALE DATA");
  check("but never calls its own old prices live", page({ heardAt: 60_000 }) === "RECONNECTING" && page({ heardAt: 60_000, now: 200_000 }) === "STALE DATA");
  check("nor prices of a lost connection", page({ linked: false }) === "RECONNECTING" && page({ linked: false, now: 1_000_000 }) === "DISCONNECTED");
  check("the source is named as asked", sourceLabel("BINANCE", false) === "Primary Data Source: Binance" && sourceLabel("BYBIT", true) === "Backup Data Source: Bybit");
}

console.log("The status of a card");
{
  const T = Date.parse("2026-12-29T10:00:00Z");
  const long: CardInput = { direction: "LONG", entryStatus: "WAITING_FOR_ENTRY", zoneLow: 99.9, zoneHigh: 100.1, firstStop: 99, stop: 99, tp1: 101, tp2: 102, tp3: 103, trail: null, expiresAt: "2026-12-29T10:30:00Z" };
  const short: CardInput = { ...long, direction: "SHORT", firstStop: 101, stop: 101, tp1: 99, tp2: 98, tp3: 97 };
  const st = (r: CardInput, p: number | null, now = T) => cardState(r, p, now);
  check("outside the zone it waits", st(long, 100.5).status === "WAITING FOR TRIGGER" && st(short, 99.5).status === "WAITING FOR TRIGGER");
  check("inside it the entry is valid", st(long, 100).enter && st(short, 100).enter && st(long, 100).status === "ACTIVE / ENTRY VALID");
  check("past the first target it is missed", st(long, 101).status === "ENTRY MISSED" && st(short, 99).status === "ENTRY MISSED");
  check("at the stop it is invalid", st(long, 99).status === "INVALIDATED" && st(short, 101).status === "INVALIDATED");
  check("after its window it is expired, even in the zone", st(long, 100, T + 1_800_000).status === "EXPIRED" && !st(long, 100, T + 1_800_000).enter);
  check("without a live price nothing can be entered", !st(long, null).enter && !st({ ...long, entryStatus: "ACTIVE" }, null).enter);
  const active = { ...long, entryStatus: "ACTIVE" };
  check("a running trade can be entered only in the zone and in time", st(active, 100).enter && !st(active, 100.6).enter && !st(active, 100, T + 1_800_000).enter && st(active, 100, T + 1_800_000).open);
  check("a running trade meets its stop or target", st(active, 98.9).status === "STOP LOSS HIT" && st(active, 101).status === "TARGET HIT" && st({ ...short, entryStatus: "ACTIVE" }, 101).status === "STOP LOSS HIT");
  check("a trade past TP1 that meets the moved stop is still a target hit", st({ ...long, entryStatus: "TP1_HIT", stop: 100 }, 99.9).status === "TARGET HIT" && !st({ ...long, entryStatus: "TP1_HIT", stop: 100 }, 99.9).open);
  const ends = { STOP_LOSS_HIT: "STOP LOSS HIT", TP3_HIT: "TARGET HIT", CLOSED_TRAIL: "TARGET HIT", CLOSED_BE: "TARGET HIT", MISSED_ENTRY: "ENTRY MISSED", EXPIRED: "EXPIRED", INVALIDATED: "INVALIDATED", CANCELLED: "INVALIDATED", CLOSED_TIME: "EXPIRED" };
  check("an ended signal never becomes an entry again", Object.entries(ends).every(([entryStatus, want]) => { const x = st({ ...long, entryStatus }, 100); return x.status === want && !x.enter && !x.open; }));
  check("prices are shown to the exchange's last decimal", exact(1557.3, decimalsOf([1557.39, 1557.3])) === "1,557.30" && exact(0.00001234, decimalsOf([0.00001234])) === "0.00001234" && decimalsOf([1e-7]) === 7);
  check("distance is measured from the trigger", distancePct(101, 100) === 1 && distancePct(99, 100) === -1 && distancePct(null, 100) === null);
}

/* ---------- stand-ins for the network ---------- */
type Socket = { url: string; readyState: number; sent: string[]; onopen?: () => void; onmessage?: (e: { data: string }) => void; onclose?: (() => void) | null; close(): void };
const sockets: Socket[] = [];
class Fake {
  static OPEN = 1;
  readyState = 0;
  sent: string[] = [];
  onopen?: () => void;
  onclose: (() => void) | null = null;
  constructor(public url: string) {
    sockets.push(this as never);
    setTimeout(() => { if (this.readyState === 0) { this.readyState = 1; this.onopen?.(); } }, 2);
  }
  send(m: string) { this.sent.push(m); }
  close() { this.readyState = 3; this.onclose?.(); }
}
globalThis.WebSocket = Fake as never;
let binance: "UP" | "BANNED" | "BROKEN" | "BLOCKED" = "UP";
const down = new Set<string>();
let lostAnswers = 0;
const asked: string[] = [];
globalThis.fetch = (async (u: string) => {
  const url = String(u);
  asked.push(url);
  if (url.includes("/fapi/")) {
    if (binance === "BANNED") return new Response(`{"code":-1003,"msg":"Way too many requests; IP banned until ${Date.now() + 600_000}. Please use the websocket for live updates to avoid bans."}`, { status: 418 });
    if (binance === "BLOCKED") return new Response("{}", { status: 451 });
    if (binance === "BROKEN") throw new TypeError("fetch failed", { cause: { code: "ENOTFOUND" } });
    if (url.includes("ticker/price")) return new Response('[{"symbol":"BTCUSDT","price":"50000","time":1}]');
    return new Response("[]");
  }
  if ([...down].some((host) => url.includes(host))) return new Response("{}", { status: 403 });
  if (url.includes("okx.com") && lostAnswers > 0) {
    lostAnswers--;
    throw new TypeError("fetch failed");
  }
  if (url.includes("okx.com")) return new Response(url.includes("tickers") ? '{"code":"0","data":[{"instId":"BTC-USDT-SWAP","last":"50020"}]}' : '{"code":"0","data":[["1","1","1","1","1","1","1","1","0"]]}');
  if (url.includes("bitget.com")) return new Response(url.includes("tickers") ? '{"code":"00000","data":[{"symbol":"BTCUSDT","lastPr":"50030"}]}' : '{"code":"00000","data":[["1","1","1","1","1","1","1"]]}');
  if (url.includes("gateio.ws")) return new Response(url.includes("tickers") ? '[{"contract":"BTC_USDT","last":"50040"}]' : '[{"t":1}]');
  if (url.includes("api.bybit.com")) return new Response('{"retCode":0,"result":{"list":[{"symbol":"BTCUSDT","lastPrice":"50010"}]}}');
  return new Response("{}");
}) as never;

const { getRegistry, primaryTrouble, returnAfterMs, isRefusal } = await import("../src/lib/providers/registry");
const { reportNoPrices } = await import("../src/lib/providers/registry");
const { getBinanceHealth, limitGroupOf } = await import("../src/lib/providers/binance");
const { livePrice, priceHubStats, startPriceHub, takeRanges, tickPriceHub } = await import("../src/lib/stream/priceHub");
type Reg = Awaited<ReturnType<typeof getRegistry>>;
/** Lets the next question go to the exchanges, as when the time between two checks is over. */
const later = async (): Promise<Reg> => { (g.__registryState as Reg).checkedAt = 0; getBinanceHealth().checkedAt = 0; return getRegistry(); };

console.log("Which exchange is used");
{
  const first = await getRegistry();
  check("Binance is used while it answers", first.active.id === "BINANCE" && !first.failover && primaryTrouble() === null);
  binance = "BROKEN";
  const once = await later();
  check("one failed check changes nothing", once.active.id === "BINANCE" && Boolean(once.suspectedAt), once.reports);
  binance = "UP";
  const fine = await later();
  check("and is forgotten when the next one succeeds", fine.active.id === "BINANCE" && !fine.suspectedAt && fine.drops.length === 0);
  binance = "BROKEN";
  await later();
  const twice = await later();
  check("two in a row bring in Bybit, with the cause", twice.active.id === "BYBIT" && twice.failover && twice.drops.length === 1 && /ENOTFOUND/.test(primaryTrouble()!.detail), twice.reports);
  check("the backup is a perpetual of the same kind", twice.active.label.includes("USDT linear perpetuals"));
  binance = "UP";
  const back = await later();
  check("Binance has to stay up before it returns", back.active.id === "BYBIT" && back.primaryUpSince !== null);
  (g.__registryState as Reg).primaryUpSince = Date.now() - returnAfterMs(1) - 1;
  const home = await later();
  check("then it takes over by itself", home.active.id === "BINANCE" && home.activeStatus === "CONNECTED" && !home.failover && primaryTrouble() === null);
  binance = "BANNED";
  const banned = await later();
  check("a refusal is believed at once", banned.active.id === "BYBIT" && isRefusal(primaryTrouble()!.detail) && /HTTP 418/.test(primaryTrouble()!.detail), banned.reports);
  check("the time of the next question is known", (primaryTrouble()!.retryAt ?? 0) > Date.now() + 590_000, primaryTrouble());
  const before = asked.filter((u) => u.includes("/fapi/")).length;
  await later(); await later();
  check("until then Binance is not asked", asked.filter((u) => u.includes("/fapi/")).length === before);
  check("nor is its archive every minute", asked.filter((u) => u.includes("data.binance.vision")).length <= 1, asked.filter((u) => u.includes("vision")));
  resetLimits();
  binance = "BLOCKED";
  check("a blocked country is named as such", /HTTP 451/.test((await later(), primaryTrouble()!.detail)), primaryTrouble());
  check("a relay does not share the ban of this server", limitGroupOf("https://www.binance.com") === limitGroupOf("https://fapi.binance.com") && limitGroupOf("https://relay.example.com") !== limitGroupOf("https://fapi.binance.com") && limitGroupOf("https://notbinance.com") !== limitGroupOf("https://fapi.binance.com"));
  binance = "UP";
  await later();
  (g.__registryState as Reg).primaryUpSince = Date.now() - 3 * 3_600_000;
  check("Binance is back for the next part", (await later()).active.id === "BINANCE");
}

console.log("Moving on without being asked");
{
  const order = (await getRegistry()).reports.map((r) => r.id);
  check("every source is listed, Binance first and Bybit second", order.join() === EXCHANGES.join() && order[0] === "BINANCE" && order[1] === "BYBIT", order);
  binance = "BLOCKED";
  const used: string[] = [(await later()).active.id];
  for (const host of ["api.bybit.com", "okx.com", "bitget.com", "gateio.ws"]) {
    down.add(host);
    used.push((await later()).active.id);
    if (used.at(-1) !== "OKX") continue;
    lostAnswers = 1;
    check("one lost answer does not change the replacement", (await later()).active.id === "OKX" && lostAnswers === 0);
  }
  check("each one that fails brings in the next", used.join() === "BYBIT,OKX,BITGET,GATE,PIONEX", used);
  down.clear();
  check("one that works is kept when an earlier one is back", (await later()).active.id === "PIONEX");
  reportNoPrices("PIONEX");
  const quiet = await getRegistry();
  check("one without live prices is left at once, though it answers", quiet.active.id === "BYBIT" && /no live price/.test(quiet.reports.find((r) => r.id === "PIONEX")?.detail ?? "no live price"), quiet.reports);
  binance = "UP";
  resetLimits();
  await later();
  (g.__registryState as Reg).primaryUpSince = Date.now() - 3 * 3_600_000;
  check("Binance takes over from any of them", (await later()).active.id === "BINANCE");
  reportNoPrices("BINANCE");
  await getRegistry();
  const silent = await later();
  check("Binance without live prices is replaced too", silent.active.id === "BYBIT" && /no live price/.test(primaryTrouble()!.detail), silent.reports);
  (g.__noPrices as Map<string, number>).clear();
  await later();
  (g.__registryState as Reg).primaryUpSince = Date.now() - 3 * 3_600_000;
  check("and is back for the next part", (await later()).active.id === "BINANCE");
}

console.log("The socket");
{
  const tick = (sym: string, p: number, at = Date.now()) => JSON.stringify([{ e: "24hrMiniTicker", E: at, s: sym, c: String(p) }]);
  startPriceHub(["BTCUSDT"]);
  startPriceHub(["BTCUSDT"]);
  await wait(40);
  const ws = sockets[0];
  check("one socket, at the address that carries market streams", sockets.length === 1 && ws.url === "wss://fstream.binance.com/market/ws/!miniTicker@arr", sockets.map((s) => s.url));
  check("an open socket without prices proves nothing", getBinanceHealth().websocket !== "UP");
  const T = Date.now();
  ws.onmessage?.({ data: tick("BTCUSDT", 50_100, T) });
  check("its first price does", getBinanceHealth().websocket === "UP" && livePrice("BTCUSDT")?.price === 50_100 && priceHubStats().state === "LIVE", priceHubStats());
  ws.onmessage?.({ data: tick("BTCUSDT", 1, T - 5000) });
  check("an older price never replaces a newer one", livePrice("BTCUSDT")?.price === 50_100 && priceHubStats().outOfOrder === 1);
  ws.onmessage?.({ data: tick("ETHUSDT", 1500, T - 120_000) });
  check("a price that was long under way is not new", Date.now() - livePrice("ETHUSDT")!.updatedAt >= 119_000);
  takeRanges();
  for (const p of [50_100, 50_400, 49_900, 50_000]) ws.onmessage?.({ data: tick("BTCUSDT", p) });
  const r = takeRanges().get("BTCUSDT")!;
  check("highs and lows are kept between two looks", r.open === 50_100 && r.high === 50_400 && r.low === 49_900 && takeRanges().size === 0, r);

  // Silence: many ticks must still give one reconnection.
  const hub = g.__priceHub as { lastFrameAt: number; attempts: number; lastMessageAt: number };
  hub.lastFrameAt = Date.now() - 31_000;
  for (let i = 0; i < 20; i++) tickPriceHub();
  check("a silent socket is closed and one reconnection planned", ws.readyState === 3 && hub.attempts === 1 && priceHubStats().reconnects === 1, priceHubStats());
  await wait(3000);
  check("it gives exactly one new socket", sockets.length === 2 && sockets[1].readyState === 1, sockets.length);
  ws.onmessage?.({ data: tick("BTCUSDT", 7, Date.now() + 1000) });
  check("the replaced socket is no longer heard", livePrice("BTCUSDT")?.price !== 7);
  sockets[1].close();
  check("a socket that never gave a price makes the next wait longer", hub.attempts === 2, hub.attempts);

  // The ban arrives while the reconnection waits.
  binance = "BANNED";
  await later();
  await wait(5300);
  const live = sockets.filter((s) => s.readyState === 1);
  check("with Bybit in use there is one socket, and it is Bybit's", live.length === 1 && live[0].url.includes("bybit") && priceHubStats().provider === "BYBIT", sockets.map((s) => [s.url, s.readyState]));
  check("no Binance price is left", livePrice("BTCUSDT") === undefined || livePrice("BTCUSDT")!.provider === "BYBIT");
  const by = live[0];
  const heard = hub.lastMessageAt;
  by.onmessage?.({ data: '{"op":"pong","success":true}' });
  check("an answer to a ping is not a price", hub.lastMessageAt === heard);
  by.onmessage?.({ data: JSON.stringify({ topic: "tickers.BTCUSDT", ts: Date.now(), data: { symbol: "BTCUSDT", lastPrice: "50010" } }) });
  check("Bybit's prices are called a backup", priceHubStats().state === "BACKUP ACTIVE" && livePrice("BTCUSDT")?.provider === "BYBIT" && priceHubStats().failover);

  resetLimits();
  binance = "UP";
  await later();
  (g.__registryState as Reg).primaryUpSince = Date.now() - 3 * 3_600_000;
  await later();
  await wait(5300);
  const now = sockets.filter((s) => s.readyState === 1);
  now[0]?.onmessage?.({ data: tick("BTCUSDT", 50_200) });
  check("when Binance returns, so do its socket and its name", now.length === 1 && now[0].url.includes("fstream.binance.com/market") && priceHubStats().state === "LIVE" && !priceHubStats().failover && livePrice("BTCUSDT")?.price === 50_200, priceHubStats());
}

console.log("The sockets of the other sources");
{
  const now = () => String(Date.now());
  const frames: Array<[string, string, string, (p: number) => string]> = [
    ["OKX", "ws.okx.com", '"instId":"BTC-USDT-SWAP"', (p) => `{"arg":{"channel":"tickers"},"data":[{"instId":"BTC-USDT-SWAP","last":"${p}","ts":"${now()}"}]}`],
    ["BITGET", "ws.bitget.com", '"instId":"BTCUSDT"', (p) => `{"action":"snapshot","data":[{"instId":"BTCUSDT","lastPr":"${p}","ts":"${now()}"}]}`],
    ["GATE", "fx-ws.gateio.ws", '"BTC_USDT"', (p) => `{"time_ms":${now()},"channel":"futures.tickers","event":"update","result":[{"contract":"BTC_USDT","last":"${p}"}]}`],
  ];
  binance = "BLOCKED";
  down.add("api.bybit.com");
  let price = 60_000;
  for (const [id, host, name, frame] of frames) {
    await later();
    await wait(5300);
    const open = sockets.filter((s) => s.readyState === 1);
    const ws = open[0];
    ws?.onmessage?.({ data: "pong" });
    ws?.onmessage?.({ data: frame(++price) });
    check(`${id}: one socket, asked for the pair, and its price is used`, open.length === 1 && ws.url.includes(host) && ws.sent.some((m) => m.includes("subscribe") && m.includes(name)) && livePrice("BTCUSDT")?.price === price && livePrice("BTCUSDT")?.provider === id && priceHubStats().state === "BACKUP ACTIVE", [open.map((s) => [s.url, s.sent]), livePrice("BTCUSDT")]);
    down.add({ OKX: "okx.com", BITGET: "bitget.com", GATE: "gateio.ws" }[id]!);
  }
  // Pionex is next and gives an empty list of prices here, as an exchange in trouble might.
  await later();
  await wait(5300);
  const hub = g.__priceHub as { dry: number; sinceAt: number };
  check("an exchange that has only just come into use is given time", priceHubStats().provider === "PIONEX" && !(g.__noPrices as Map<string, number>).has("PIONEX"));
  Object.assign(hub, { dry: 2, sinceAt: Date.now() - 61_000 });
  await wait(5300);
  check("after a minute without a price it is given up", (g.__noPrices as Map<string, number>).has("PIONEX"), hub.dry);
}

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
