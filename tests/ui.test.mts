/**
 * Every page in a real browser, at phone, tablet and desktop width: no console error, no sideways scroll,
 * nothing loaded from another address, and controls that answer. The app must already be running.
 * The two signals are made up and exist only in the test's browser; nothing is saved.
 * Run: npm install --no-save playwright && npx playwright install chromium, then BASE_URL=http://localhost:3000 npm run test:ui
 */
import { createRequire } from "node:module";

/** The few parts of Playwright used here. It is not a dependency, so that a deploy does not download it. */
type Page = {
  goto(u: string): Promise<{ status(): number } | null>;
  on(e: string, f: (x: never) => void): void;
  route(u: string, f: (r: { fulfill(x: { json: unknown }): Promise<void> }) => void): Promise<void>;
  evaluate<T>(f: () => T): Promise<T>;
  waitForTimeout(ms: number): Promise<void>;
  click(s: string): Promise<void>;
  fill(s: string, v: string): Promise<void>;
  isVisible(s: string): Promise<boolean>;
  waitForSelector(s: string, o?: { state: "attached"; timeout: number }): Promise<unknown>;
  textContent(s: string): Promise<string | null>;
  url(): string;
  keyboard: { press(k: string): Promise<void> };
  screenshot(o: { path: string; fullPage: boolean }): Promise<unknown>;
};
type Context = { newPage(): Promise<Page>; close(): Promise<void> };
type Browser = { newContext(o: object): Promise<Context>; close(): Promise<void> };
const { chromium } = createRequire(import.meta.url)("playwright") as { chromium: { launch(): Promise<Browser> } };

const BASE = process.env.BASE_URL ?? "http://localhost:3000";
const SHOTS = process.env.SHOTS;
const PAGES = ["/", "/trade", "/belajar", "/agents", "/intelligence", "/performance", "/paper", "/learning", "/screener", "/backtest", "/history", "/system", "/settings", "/mcp", "/analysis/BTCUSDT"];
const WIDTHS = [375, 768, 1280];
const httpCredentials = process.env.APP_PASSWORD ? { username: "test", password: process.env.APP_PASSWORD } : undefined;

let passed = 0;
let failed = 0;
function check(label: string, ok: boolean, detail: unknown = "") {
  if (ok) passed++;
  else failed++;
  if (!ok) console.log(` FAIL  ${label}${detail === "" ? "" : ` -> ${JSON.stringify(detail)}`}`);
}

const signal = (symbol: string, direction: "LONG" | "SHORT", price: number) => {
  const s = direction === "LONG" ? 1 : -1;
  const now = Date.now();
  return {
    rank: 1, signalId: `UI-${symbol}`, symbol, exchange: "UITEST", instrument: "USDT_PERPETUAL", timeframe: "15m", direction, score: 86, rating: "A", adjustedScore: 86, published: true, actionable: true, state: "WAITING_ENTRY", decision: "APPROVED",
    validity: "VALID TO ENTER", reason: "", entry: 100, zoneLow: 99.8, zoneHigh: 100.2, stop: 100 - 1.5 * s, tp1: 100 + 1.5 * s, tp2: 100 + 3 * s, tp3: 100 + 4.5 * s, trail: 1.8, netRr: 2.4, fill: null, openR: null, resultR: null, price, priceAgeMs: 500, ageMs: 60_000,
    at: new Date(now - 60_000).toISOString(), regime: "RANGING", consensus: null, strategyVersion: "v6", btcAlignment: "WITH", entryStatus: "WAITING_FOR_ENTRY", expiresAt: new Date(now + 1_800_000).toISOString(), costPct: 0.18, firstStop: 100 - 1.5 * s, rr: [1, 2, 3],
    indicators: ["Ultimate SMC", "VuManChu Cipher B", "EMA200", "MACD", "ASI(10)", "ATR(14)"].map((name) => ({ name, pass: name !== "MACD" })), endedAt: null, checkedAt: new Date(now).toISOString(), notes: { reasons: ["Tenaga belian sedang menguat"], cautions: ["Pasaran bergerak mendatar, tiada arah yang jelas"] },
  };
};

const browser = await chromium.launch();
async function open(width: number, extra: object = {}) {
  const context = await browser.newContext({ viewport: { width, height: width < 500 ? 812 : 900 }, httpCredentials, ...extra });
  const page = await context.newPage();
  const problems: string[] = [];
  page.on("console", (m: { type(): string; text(): string }) => void (["error", "warning"].includes(m.type()) && problems.push(m.text())));
  page.on("pageerror", (e: Error) => void problems.push(e.message));
  page.on("response", (r: { status(): number; url(): string }) => void (r.status() >= 400 && problems.push(`${r.status()} ${r.url()}`)));
  page.on("request", (r: { url(): string }) => void (/^(https?|wss?):/.test(r.url()) && new URL(r.url()).host !== new URL(BASE).host && problems.push(`outside request: ${r.url()}`)));
  return { page, problems, context };
}
/** What must hold on every page, whatever it shows. */
async function shape(page: Page, name: string, problems: string[]) {
  const s = await page.evaluate(() => ({
    over: document.documentElement.scrollWidth - window.innerWidth,
    h1: document.querySelectorAll("h1").length,
    parts: ["header", "main", "footer", "nav"].filter((t) => !document.querySelector(t)),
    nameless: [...document.querySelectorAll("button, a, input, select")].filter((e) => !(e.textContent?.trim() || e.getAttribute("aria-label") || e.getAttribute("title") || e.closest("label"))).length,
  }));
  check(`${name}: no sideways scroll`, s.over <= 0, s.over);
  check(`${name}: one main heading`, s.h1 === 1, s.h1);
  check(`${name}: header, main, footer and nav`, s.parts.length === 0, s.parts);
  check(`${name}: every control has a name`, s.nameless === 0, s.nameless);
  check(`${name}: no console error, failed or outside request`, problems.length === 0, problems.slice(0, 3));
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/${name.replace(/\W+/g, "_")}.png`, fullPage: true });
}

const everyPage = WIDTHS.map(async (width) => {
  const { page, problems, context } = await open(width);
  for (const path of PAGES) {
    problems.length = 0;
    const res = await page.goto(BASE + path);
    check(`${width} ${path}: answers`, res?.status() === 200, res?.status());
    await page.waitForSelector("h1");
    await page.waitForTimeout(1200);
    await shape(page, `${width} ${path}`, problems);
  }
  await context.close();
});

const controls = WIDTHS.map(async (width) => {
  const { page, problems, context } = await open(width);
  await page.route("**/api/ranked**", (r) => void r.fulfill({ json: { rows: [signal("SOLUSDT", "LONG", 100.1), signal("XRPUSDT", "SHORT", 101)], freshness: { stale: false }, record: "Baru 1 dagangan latihan selesai." } }));
  await page.goto(BASE);
  await page.waitForSelector(".decision");
  await shape(page, `${width} beginner cards`, problems);
  check(`${width}: every beginner card says it is unproven`, await page.evaluate(() => [...document.querySelectorAll(".decision")].every((c) => c.textContent?.includes("Belum terbukti untung"))));
  await page.click(".modes button:last-child");
  await page.waitForSelector(".signal-card");
  await page.waitForTimeout(1500);
  await shape(page, `${width} full cards`, problems);
  check(`${width}: every full card says it is unproven`, await page.evaluate(() => [...document.querySelectorAll(".signal-card")].every((c) => c.textContent?.includes("Unproven"))));
  const text = (await page.textContent("main")) ?? "";
  check(`${width}: coverage, confirmed, developing and watchlist are four sections`, await page.evaluate(() => ["Market coverage", "Confirmed signals", "Developing setups", "Market watchlist"].every((x) => document.querySelectorAll(`section[aria-label="${x}"]`).length === 1)));
  check(`${width}: subscribed, monitored and analysed pairs are told apart`, ["Target", "Discovered", "Subscribed", "Monitored now", "Analysed", "Data freshness", "WebSocket", "Data provider"].every((x) => text.includes(x)));
  check(`${width}: a developing setup is never shown as confirmed`, await page.evaluate(() => [...document.querySelectorAll('section[aria-label="Developing setups"] tbody tr')].every((r) => r.textContent?.includes("Not yet confirmed"))));
  await page.fill('input[aria-label="Find a setup"]', "NOSUCHPAIR");
  check(`${width}: what a filter hides is counted`, await page.evaluate(() => { const s = document.querySelector('section[aria-label="Developing setups"]')!; return s.querySelectorAll("tbody tr").length === 0 && (/hidden by the filters/.test(s.textContent ?? "") || !/\d/.test(s.querySelector("h2 span")?.textContent ?? "") || s.querySelector("h2 span")?.textContent?.trim() === "0"); }));
  await page.fill('input[aria-label="Find a setup"]', "");
  if (await page.isVisible(".board tr.clickable")) {
    await page.click(".board tr.clickable");
    check(`${width}: a board row opens`, await page.isVisible('.board tr[data-open] + tr'));
  }

  const narrow = await page.isVisible(".nav-toggle");
  const toggle = narrow ? ".nav-toggle" : ".nav-more > button";
  check(`${width}: more pages start hidden`, !(await page.isVisible('a[href="/settings"]')));
  await page.click(toggle);
  check(`${width}: the menu opens`, await page.isVisible('a[href="/settings"]'));
  await page.keyboard.press("Escape");
  check(`${width}: Escape closes it`, !(await page.isVisible('a[href="/settings"]')));
  for (const href of ["/trade", "/screener", "/belajar", "/paper", "/performance", "/history", "/agents", "/intelligence", "/learning", "/backtest", "/system", "/settings", "/mcp"]) {
    if (narrow || !(await page.isVisible(`.nav-panel a[href="${href}"]`))) await page.click(toggle);
    await page.click(`.nav-panel a[href="${href}"]`);
    await page.waitForSelector(`.nav-panel a[href="${href}"][aria-current="page"]`, { state: "attached", timeout: 10_000 }).catch(() => undefined);
    check(`${width}: the menu leads to ${href}`, new URL(page.url()).pathname === href, page.url());
  }
  await context.close();
});
/** One made-up signal on each timeframe, so that the board is checked whatever the market does. */
const board = WIDTHS.map(async (width) => {
  const { page, problems, context } = await open(width);
  const now = Date.now();
  const one = (id: string, tf: string, symbol: string, direction: string, score: number, rank: number) => ({
    id, rank, tf, symbol, exchange: "UITEST", direction, grade: "B", score, raw: 65, rankScore: score, strategies: ["TREND"], kind: "TREND_FOLLOWING", status: "READY", price: 101, trigger: 100, zoneLow: 100, zoneHigh: 100.2, stop: 98, tp: [102, 104, 106], inZone: false,
    rr: 3, netRr: 2.8, costShare: 0.05, stopAtr: 2, atrPct: 1, at: now - 60_000, expiresAt: now + 3_600_000, enteredAt: null, used: 0, lean: 0, near: [], htf: [{ tf: "1d", side: 1, trend: 1 }],
    parts: ["htf", "structure", "momentum", "timing", "risk"].map((key) => ({ key, weight: 20, value: 0.7 })), supports: ["MACD"], against: [], missing: [], outcome: "WAITING_FOR_ENTRY", tpHit: 0, r: null, openR: null, confirmed: false,
  });
  const rows = [one("a", "4h", "SOLUSDT", "LONG", 80, 1), one("b", "15m", "XRPUSDT", "SHORT", 78, 2), one("c", "1h", "ADAUSDT", "LONG", 75, 3)];
  await page.route("**/api/v3/opportunities", (r) => void r.fulfill({ json: { enabled: true, at: now, ready: true, readAt: now, pairs: 150, onHold: 0, unread: 0, marketAt: now, grades: { A: 85, B: 70, C: 55 }, frames: ["15m", "1h", "4h"], rows, ended: 0, tally: [] } }));
  await page.goto(BASE);
  await page.waitForSelector(".frames button");
  await page.waitForSelector(".signal-card");
  const cards = () => page.evaluate(() => [...(document.querySelector(".frames")!.closest("section") as Element).querySelectorAll(".signal-card h3")].map((e) => e.textContent?.replace(/#\d+/, "").trim()).join());
  check(`${width}: the board mixes the three timeframes by ranking`, (await cards()) === "SOL,XRP,ADA", await cards());
  for (const [n, want] of [[2, "XRP"], [3, "ADA"], [4, "SOL"], [1, "SOL,XRP,ADA"]] as const) {
    await page.click(`.frames button:nth-child(${n})`);
    check(`${width}: timeframe button ${n} shows its own`, (await cards()) === want, await cards());
  }
  await page.click(".signal-card button");
  await page.waitForSelector(".card-details");
  await shape(page, `${width} board`, problems);
  await context.close();
});
/** A plan, a noted trade and its end, on whatever price is live. */
const trading = WIDTHS.map(async (width) => {
  const { page, problems, context } = await open(width);
  await page.goto(`${BASE}/trade`);
  await page.waitForSelector(".trade-price .badge-bull", { state: "attached", timeout: 30_000 });
  await page.waitForSelector(".live-chart canvas", { state: "attached", timeout: 30_000 });
  await page.click(".side-long");
  await page.click("text=Isi contoh jarak");
  check(`${width}: a full plan has a size`, await page.isVisible(".plan-result"));
  await page.fill(".plan-fields label:nth-child(2) input", "999999999");
  check(`${width}: a stop on the wrong side has none`, !(await page.isVisible(".plan-result")) && ((await page.textContent(".checks")) ?? "").includes("mesti di bawah"));
  await page.click("text=Isi contoh jarak");
  await page.click("text=Saya sudah buka posisi");
  await page.click("text=Simpan catatan");
  await page.waitForSelector(".own-trade");
  await page.goto(`${BASE}/trade?pair=ETHUSDT`);
  await page.waitForSelector(".own-result small", { state: "attached", timeout: 30_000 });
  check(`${width}: a noted trade survives a reload and has a live result`, ((await page.textContent(".own-result")) ?? "").includes("USDT"));
  await shape(page, `${width} open trade`, problems);
  await page.click("text=Catat penutupan");
  await page.click(".own-trade form .btn-primary");
  check(`${width}: a closed trade joins the record`, !(await page.isVisible(".own-trade")) && ((await page.textContent("main")) ?? "").includes("1 dagangan"));
  await context.close();
});
await Promise.all([...everyPage, ...controls, ...board, ...trading]);

{
  const { page, context } = await open(1280, { reducedMotion: "reduce" });
  await page.goto(BASE);
  await page.waitForTimeout(800);
  check("reduced motion stops every animation", await page.evaluate(() => [...document.querySelectorAll("*")].every((e) => { const s = getComputedStyle(e); return s.animationName === "none" && !s.transitionDuration.split(",").some((d) => parseFloat(d) > 0 && s.transitionProperty !== "none"); })));
  const meta = await page.evaluate(() => ({
    description: document.querySelector('meta[name="description"]')?.getAttribute("content"),
    og: ["title", "description", "image"].filter((k) => !document.querySelector(`meta[property="og:${k}"]`)),
    schema: JSON.parse(document.querySelector('script[type="application/ld+json"]')?.textContent ?? "{}")["@type"],
    scripts: [...document.scripts].filter((s) => s.src && new URL(s.src).host !== location.host).length,
  }));
  check("description, Open Graph and Schema.org are present", Boolean(meta.description) && meta.og.length === 0 && meta.schema === "WebApplication", meta);
  check("no script comes from another address", meta.scripts === 0);
  await context.close();
}
await browser.close();
console.log(`${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
