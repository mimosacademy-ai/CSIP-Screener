/**
 * One signal from the panel to its review, on a real PostgreSQL database with a stand-in exchange.
 * Its candles are generated, so it runs only on a dedicated local PostgreSQL _test database.
 * Requires CSIP_E2E_DISPOSABLE_TARGET=<literal-loopback>:<port>/<database_test>,
 * set only after an operator explicitly authorizes truncation on that instance.
 */
import "./env.mts";
import { asc, eq, inArray, sql } from "drizzle-orm";

import { DISPOSABLE_PG_IDENTITY_SQL, disposablePgTarget, type PgIdentity, verifyDisposablePgIdentity } from "./e2e-pg-target.mts";

const target = disposablePgTarget();
for (const k of ["ANTHROPIC_API_KEY", "TELEGRAM_BOT_TOKEN", "TELEGRAM_CHAT_ID"]) delete process.env[k];

const { db, pool } = await import("../src/db");
try {
  verifyDisposablePgIdentity((await pool.query<PgIdentity>(DISPOSABLE_PG_IDENTITY_SQL)).rows, target);
} catch (error) {
  await pool.end();
  throw error;
}
const t = await import("../src/db/schema");
const { FORWARD_GATE_DAYS, FORWARD_GATE_TRADES, TF_MS } = await import("../src/lib/config");
const { CLAUDE_MODEL, setClaudeClient } = await import("../src/lib/agents/claude");
const { ANALYSTS } = await import("../src/lib/agents/types");
const { getEffectiveSettings, presetForTimeframe } = await import("../src/lib/engine/presets");
const { setupId } = await import("../src/lib/engine/recent");
const { analyzeMultiTimeframe } = await import("../src/lib/engine/mtf");
const { evaluateCandidate } = await import("../src/lib/engine/signal");
const { buildSnapshot, consider, expireCandidates } = await import("../src/lib/engine/candidates");
const { endWaiting, monitorEntryValidity, publishSignal } = await import("../src/lib/engine/v3scanner");
const { accountState } = await import("../src/lib/engine/paper");
const { advance } = await import("../src/lib/engine/lifecycle");
const { propose, reviewEnded } = await import("../src/lib/learning/review");
const { activeVersion, promote, resetVersionCache } = await import("../src/lib/learning/versions");
const { dossier, performance, rankedSignals } = await import("../src/lib/queries");
const { startPriceHub, tickPriceHub, priceHubStats, livePrices, livePrice, livePriceOn, followElsewhere, setDesiredSymbols } = await import("../src/lib/stream/priceHub");
const { binanceProvider } = await import("../src/lib/providers/binance");
const { bybitProvider } = await import("../src/lib/providers/bybit");
type Snapshot = import("../src/lib/agents/types").Snapshot;
type Candle = import("../src/lib/providers/types").Candle;
type Timeframe = import("../src/lib/config").Timeframe;
type ProductionFrame = "1h" | "4h";
type UniverseRow = import("../src/lib/engine/universe").UniverseRow;
type MarketFlow = import("../src/lib/providers/flow").MarketFlow;

// The exchange is a stand-in. Do not let scanner/monitor fallbacks, alerts or
// provider evidence collectors call external services while running these tests.
globalThis.fetch = async () => { throw new Error("Network disabled in E2E fixture"); };
globalThis.WebSocket = class { constructor() { throw new Error("Network disabled in E2E fixture"); } } as unknown as typeof WebSocket;

// Deterministic, explicitly labelled SYNTHETIC_FIXTURE venue observations feed
// the real approval gate. This is not live evidence and is never relabelled.
const { installE2eVenueEvidenceSeam } = await import("./v3-32-e2e-evidence.mts");
installE2eVenueEvidenceSeam();

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
let passed = 0;
let failed = 0;
function check(label: string, ok: boolean, detail: unknown = "") {
  if (ok) passed++;
  else failed++;
  console.log(`${ok ? "  ok  " : " FAIL "} ${label}${ok || detail === "" ? "" : ` -> ${JSON.stringify(detail)}`}`);
}

await db.execute(sql`truncate signals, signal_candidates, market_snapshots, agent_assessments, agent_debates, risk_decisions, lifecycle_events, paper_trades, trade_reviews, improvement_proposals, strategy_events, strategy_versions, model_invocations, candles restart identity cascade`);

/* ---------- a stand-in exchange ---------- */
const VENUE = "BYBIT";
// Deterministic, explicitly synthetic fixture market: an uptrend with regular
// swings, so the real analysis finds higher highs, higher lows and a mid-range
// volatility rank by itself. The newest closed bar is pinned at 100, the fixture
// entry. Shape depends only on the symbol and the distance from the newest bar
// (0 = still forming), never on the wall clock, so a run does not change with
// the hour it is started. BTC and ETH differ: identical factor series would be
// collinear and no beta could be estimated from them.
const wave = (i: number, period: number) => 0.022 * (1 + 0.35 * Math.sin(i / 19)) * Math.sin((2 * Math.PI * (i + 3)) / period);
const swing = (symbol: string, i: number) => {
  const btc = wave(i, 26), eth = 0.6 * btc + 0.6 * wave(i, 17);
  // Other pairs follow BTC loosely and add a swing of their own.
  return symbol === "BTCUSDT" ? btc : symbol === "ETHUSDT" ? eth : 0.7 * btc + 0.3 * wave(i, 11);
};
const closeAt = (symbol: string, back: number) => 100 * Math.exp(-(back - 1) * 0.0022 + swing(symbol, back) - swing(symbol, 1));
const candle = (symbol: string, tf: Timeframe, open: number, back: number): Candle => {
  const close = closeAt(symbol, back), openPx = closeAt(symbol, back + 1);
  return {
    openTimeMs: open, closeTimeMs: open + TF_MS[tf] - 1, open: openPx, close,
    high: Math.max(openPx, close) * 1.0008, low: Math.min(openPx, close) * 0.9992,
    volume: 1000 + (back % 7), turnover: 100_000,
  };
};
const stub = {
  id: VENUE, label: "Stand-in", exchange: VENUE,
  getKlines: async ({ symbol, tf, startMs, endMs, limit }: Parameters<typeof bybitProvider.getKlines>[0]) => {
    const step = TF_MS[tf];
    const end = Math.min(endMs ?? Date.now(), Date.now());
    const first = startMs === undefined ? Math.floor(end / step) * step - limit * step : Math.ceil(startMs / step) * step;
    return Array.from({ length: limit }, (_, i) => first + i * step)
      .map((open) => candle(symbol, tf, open, Math.floor(Date.now() / step) - open / step))
      .filter((c) => c.closeTimeMs < end);
  },
  listTickers: async () => [], listInstruments: async () => [],
};
const g = globalThis as unknown as Record<string, unknown>;
const s = await getEffectiveSettings("1h");
const connect = (active: unknown) => { g.__registryState = { active, activeStatus: "CONNECTED", primary: { id: s.exchange }, reports: [], failover: false, primaryUpSince: null, checkedAt: Date.now() + 1e9 }; };
connect(stub);
bybitProvider.getKlines = (args) => stub.getKlines(args); // The recovery monitor looks up the pinned venue by ID.
const price = (symbol: string, p: number, age = 0) => livePrices().set(symbol, { symbol, price: p, prevPrice: p, direction: "FLAT", updatedAt: Date.now() - age, provider: VENUE });

type PlanOverrides = Partial<{
  entryPrice: number; triggerPrice: number; entryZoneLow: number; entryZoneHigh: number;
  stopLoss: number; invalidationLevel: number; tp1: number; tp2: number; tp3: number;
  rrTp1: number; rrTp2: number; rrTp3: number; netRr: number;
}>;

async function setup(symbol: string, change: (snap: Snapshot) => void = () => {}, tf: ProductionFrame = "1h", plan: PlanOverrides = {}) {
  const settings = await getEffectiveSettings(tf);
  // Stricter than the 0.5% default, so several fixtures fit under the real
  // exposure and stress caps. No guard, threshold or cap is relaxed.
  settings.risk.riskPerTradePct = 0.2;
  const { id: presetId, config: preset } = presetForTimeframe(tf);
  const row: UniverseRow = {
    symbol, baseCoin: symbol.slice(0, -4), exchange: VENUE, provider: VENUE, status: "Trading", historyOk: true,
    tickSize: 0.0001, pricePrecision: 4, turnover24h: 1e9, volume24h: 1e7, rank: 1, lastPrice: 100, priceChangePct24h: 1,
    quantityRules: { step: 0.0001, min: 0.0001, max: 100_000, minNotional: 1 },
  };
  const mtf = await analyzeMultiTimeframe(symbol, settings);
  // A stand-in for a textbook LONG structure on the entry candle, like the
  // snapshot readings below. The V3 score tops out only a little above its 70
  // threshold, so generated candles alone do not reach it. Everything after
  // this (score, costs, risk, kill switch, database) is the production code.
  const leg = mtf.analyses[tf].legs.LONG;
  Object.assign(leg.smc, { age: 1, trendAgrees: true, choch: true });
  Object.assign(leg.macd, { agrees: true, expanding: true });
  Object.assign(leg.asi, { agrees: true, rising: true });
  Object.assign(leg.features, { emaStack: 1, slopeAtr: 2, rsi: 75, swing: "HH_HL", rangePos: 0.1, atrRank: 0.5 });
  leg.ema.side = 1;
  const base = evaluateCandidate(tf, "LONG", mtf, settings, row);
  // Feed a synthetic screen hit into the real panel and production publisher.
  // No stored approval, measured venue history, or approval override is fabricated.
  const rec = {
    ...base, setup: true, score: 88, rating: "A" as const, anchorMs: mtf.analyses[tf].openTimeMs, entryPrice: 100, triggerPrice: 100, entryZoneLow: 99.9, entryZoneHigh: 100.1,
    // A 5% stop with a 2/4/7R ladder. Wider than the presets' own targets: the
    // V3 cost model charges the stress funding rate for the whole maximum hold,
    // and this fixture tests publication, not whether such targets are realistic.
    stopLoss: 95, invalidationLevel: 95, tp1: 110, tp2: 120, tp3: 135, rrTp1: 2, rrTp2: 4, rrTp3: 7, netRr: 6.5, stopAtr: 1.5, atrPct: 0.5, missing: [], gates: base.gates.map((x) => ({ ...x, pass: true })),
    ...plan,
  };
  const now = Date.now();
  const flow: MarketFlow = { exchange: VENUE, instrument: "USDT_PERPETUAL", symbol, bid: 99.99, ask: 100.01, spreadPct: 0.02, imbalance: 0.3, depthUsd: 1e6, fundingRate: -0.0005, openInterestUsd: 1e8, turnover24h: 1e9, exchangeTimeMs: now, fundingObservationMs: now - 1000, receivedAtMs: now };
  const view = { regime4h: "TRENDING_UP", regime1h: "TRENDING_UP", side4h: 1, side1h: 1, atrRank1h: 0.5 } as const;
  const snap = buildSnapshot({ symbol, exchange: VENUE, tf, rec, mtf, flow, market: { btc: view, eth: view }, settings });
  for (const f of Object.values(snap.frames)) {
    Object.assign(f, { emaSide: 1, regime: "TRENDING_UP", structure: 1, lastBreak: "BULL BOS", swingHigh: 104, swingLow: 97, waveTrend: 4, moneyFlow: 3, macdHistogram: 0.2, asiAboveAverage: 9, divergence: null });
    f.features = { ...f.features, ema20: 99.5, ema50: 99, ema200: 97, emaStack: 1, slopeAtr: 1, rsi: 58, bbPos: 0.6, relVolume: 1.4, volumeBalance: 0.4, atrRank: 0.5, swing: "HH_HL", rangePos: 0.4, stretchAtr: 0.5 };
  }
  change(snap);
  if (rec.anchorMs === null) throw new Error(`Fixture ${tf} is missing its candle anchor`);
  return { id: setupId(row, tf, rec.direction, rec.anchorMs), snap, rec, tf, ctx: { row, mtf, settings, preset, presetId, provider: VENUE }, anchor: rec.anchorMs, flow };
}
const path = async (id: string) => (await db.select({ to: t.lifecycleEvents.toState }).from(t.lifecycleEvents).where(eq(t.lifecycleEvents.signalId, id)).orderBy(asc(t.lifecycleEvents.seq))).map((e) => e.to).join(">");
const paperOf = async (id: string) => (await db.select().from(t.paperTrades).where(eq(t.paperTrades.signalId, id)))[0];
const count = async (table: never) => (await db.select({ n: sql<number>`count(*)::int` }).from(table))[0].n;
type Fixture = Awaited<ReturnType<typeof setup>>;
const publish = (x: Fixture) => {
  // The stand-in book is re-quoted at publication time so the 30s freshness
  // guard measures a live-looking fixture book; prices/levels are unchanged.
  const now = Date.now();
  x.flow.exchangeTimeMs = now;
  x.flow.fundingObservationMs = now - 1000;
  x.flow.receivedAtMs = now;
  return publishSignal(x.ctx, x.rec, x.tf, x.flow);
};
const panel = (x: Fixture, settings = x.ctx.settings) => consider(x.id, x.snap, x.ctx.presetId, settings, x.anchor);
const clearFixture = async (...ids: string[]) => {
  for (const table of [t.signalIndicatorSnapshots, t.paperTrades, t.lifecycleEvents, t.riskDecisions, t.agentAssessments, t.agentDebates, t.marketSnapshots, t.signalCandidates, t.signals]) {
    await db.delete(table).where(inArray((table as typeof t.signals).signalId, ids));
  }
};

console.log("Production publication fixtures (synthetic screen and book; real approval and database writes)");
const a = await setup("AAAUSDT");
// The shared ladder clears the H4 swing preset's 2.5R too.
const h4 = await setup("HH4USDT", () => {}, "4h");
check("a caller cannot opt M15 into production", await publishSignal(
  { ...a.ctx, settings: { ...a.ctx.settings, signalTimeframes: ["15m", "1h", "4h"] } },
  a.rec, "15m", a.flow,
).then(() => false, (err: Error) => /not an active production signal timeframe/.test(err.message)));
for (const x of [h4, a]) {
  const panelApproved = await panel(x);
  // Call the actual production publisher even when the panel rejects; verify
  // that the production guard never silently replaces its decision with a seed.
  const publication = await publish(x);
  const [row] = await db.select().from(t.signals).where(eq(t.signals.signalId, x.id));
  const paper = await paperOf(x.id);
  const published = panelApproved && publication === "NEW" && row?.entryTf === x.tf && paper?.status === "PLANNED";
  const missing = !panelApproved || publication === "NOT_APPROVED";
  const [candidateRow] = await db.select({ decision: t.signalCandidates.decision, reasons: t.signalCandidates.reasons, consensus: t.signalCandidates.consensus })
    .from(t.signalCandidates).where(eq(t.signalCandidates.signalId, x.id));
  check(`${x.tf} publication and pending paper reserve through the real gate`, published,
    { panelApproved, publication, candidatePath: await path(x.id), dataProblems: x.snap.problems, paperStatus: paper?.status,
      candidateDecision: candidateRow?.decision, candidateReasons: candidateRow?.reasons, consensus: candidateRow?.consensus });
  if (missing) {
    check(`${x.tf} non-approved fixture leaves no signal or reservation`, !row && !paper);
    console.error(`BLOCKED: ${x.tf} fixture did not clear the production gates. No approval or native venue evidence was substituted.`);
  }
  if (x === h4) await clearFixture(h4.id);
}
if (failed) {
  await pool.end();
  process.exit(1); // No downstream lifecycle assertion is reported as passing without publication.
}

console.log("From the panel to a closed paper trade");
{
  check("the snapshot carries its exchange, instrument and time", a.snap.exchange === VENUE && a.snap.instrument === "USDT_PERPETUAL" && a.snap.takenAtMs > 0 && a.snap.problems.length === 0, a.snap.problems);
  const kept = await db.select().from(t.agentAssessments).where(eq(t.agentAssessments.signalId, a.id));
  check("five analysts and the strategist are on record", kept.length === 6 && ANALYSTS.every((x) => kept.some((k) => k.agent === x)) && kept.every((k) => k.promptVersion && k.engine === "RULES"), kept.map((k) => k.agent));
  check("it is not published again", (await publish(a)) === "PUBLISHED" && (await paperOf(a.id)).status === "PLANNED");
  check("a second look at the same candle changes nothing", !(await panel(a)));
  price("AAAUSDT", 100.5);
  await monitorEntryValidity(s);
  check("away from the entry zone nothing is filled", (await paperOf(a.id)).status === "PLANNED");
  price("AAAUSDT", 100);
  await monitorEntryValidity(s);
  check("in the zone the paper trade opens", (await paperOf(a.id)).status === "OPEN");
  check("a filled signal cannot be cancelled", !(await endWaiting(a.id, "CANCELLED", "test")));
  price("AAAUSDT", 94.9);
  await monitorEntryValidity(s);
  const done = await paperOf(a.id);
  check("at the stop it closes with a loss after costs", done.status === "CLOSED" && (done.realizedR as number) < -1 && (done.netPnl as number) < 0, done);
  check("the loss is close to the risk that was planned", Math.abs(done.netPnl as number) < done.equityBefore * 0.006, done.netPnl);
  check("every state is on record in order", (await path(a.id)) === "CANDIDATE>EVALUATING>APPROVED>WAITING_ENTRY>ACTIVE>IN_POSITION>CLOSED", await path(a.id));
  price("AAAUSDT", 110);
  await monitorEntryValidity(s);
  check("a closed trade never changes", JSON.stringify(await paperOf(a.id)) === JSON.stringify(done));
  check("the account carries the loss", Math.abs((await accountState(s)).equity - s.risk.paperEquity - (done.netPnl as number)) < 1e-6);
}

console.log("Between two looks");
{
  const { cardState } = await import("../src/lib/card");
  const { levelProblem } = await import("../src/lib/engine/trade");
  const hub = () => (g.__priceHub as { ranges: Map<string, object> });
  const move = (symbol: string, open: number, high: number, low: number, provider: string = VENUE) => hub().ranges.set(symbol, { provider, since: Date.now(), open, high, low });
  const card = async (id: string, p: number) => { const [r] = await rankedSignals({ signalId: id }); return { r, c: cardState(r, p, Date.now()) }; };
  const m = await setup("MMMUSDT");
  await panel(m);
  price("MMMUSDT", 100.5);
  await publish(m);
  const waiting = await card(m.id, 100.5);
  check("the reading carries what a card shows", waiting.r.score === 88 && waiting.r.rating === "A" && waiting.r.entry === 100 && waiting.r.firstStop === 95 && waiting.r.rr.join() === "2,4,7" && waiting.r.indicators.length === 11 && waiting.r.timeframe === m.tf && waiting.r.checkedAt !== null, waiting.r);
  check("a waiting signal is a waiting card", waiting.c.status === "WAITING FOR TRIGGER" && waiting.c.open && !waiting.c.enter, waiting.c);
  move("MMMUSDT", 100.5, 100.5, 95, "OTHER");
  await monitorEntryValidity(s);
  check("a move on another exchange is ignored", (await paperOf(m.id)).status === "PLANNED");
  await wait(5);
  move("MMMUSDT", 100.5, 100.6, 100);
  await monitorEntryValidity(s);
  check("a touch of the zone between two looks opens the trade", (await paperOf(m.id)).status === "OPEN", (await paperOf(m.id)).status);
  await wait(5);
  move("MMMUSDT", 100.5, 100.6, 94.9);
  await monitorEntryValidity(s);
  const [hit] = await rankedSignals({ status: "ALL", signalId: m.id });
  check("a spike to the stop between two looks closes it", (await paperOf(m.id)).outcome === "STOP_LOSS_HIT" && cardState(hit, 100.5, Date.now()).status === "STOP LOSS HIT", hit.entryStatus);
  check("it stays among the recent signals", (await rankedSignals({ status: "RECENT" })).some((r) => r.signalId === m.id) && !(await rankedSignals({ status: "OPEN" })).some((r) => r.signalId === m.id));
  check("levels on the wrong side are named", levelProblem("LONG", 100, 101, [102]) !== null && levelProblem("SHORT", 100, 99, [98]) !== null && levelProblem("LONG", 100, 99, [101, 102, 103]) === null && levelProblem("SHORT", 100, 101, [99, 98, 97]) === null);
  const bad = await setup("NNNUSDT");
  await panel(bad);
  bad.rec.stopLoss = 101;
  check("and such a signal is never published", await publish(bad).then(() => false, (e: Error) => /wrong side/.test(e.message)));
  await clearFixture(m.id, bad.id);
}

console.log("Signals that never traded");
const b = await setup("BBBUSDT");
{
  await panel(b);
  await publish(b);
  check("the operator can cancel a waiting signal", await endWaiting(b.id, "CANCELLED", "Cancelled by the operator"));
  const p = await paperOf(b.id);
  check("a cancelled signal has no result", p.status === "NOT_FILLED" && p.netPnl === null && p.realizedR === null);
  const c = await setup("CCCUSDT");
  await panel(c);
  await publish(c);
  await db.update(t.signals).set({ expiresAt: new Date(Date.now() - 1000), confirmedAt: new Date(Date.now() - 3_600_000) }).where(eq(t.signals.signalId, c.id));
  price("CCCUSDT", 100.4);
  await monitorEntryValidity(s);
  const [sig] = await db.select().from(t.signals).where(eq(t.signals.signalId, c.id));
  check("without a fill it ends when its time is up", ["EXPIRED", "MISSED_ENTRY"].includes(sig.status) && (await path(c.id)).endsWith("WAITING_ENTRY>EXPIRED") && (await paperOf(c.id)).netPnl === null, [sig.status, await path(c.id)]);
}

console.log("Signals that are held back");
{
  const old = await setup("DDDUSDT", (x) => x.problems.push("The newest 1H candle is missing"));
  check("stale data is never approved", !(await panel(old)) && (await path(old.id)) === "CANDIDATE>EVALUATING>DATA_UNAVAILABLE", await path(old.id));
  const poor = await setup("EEEUSDT", (x) => { x.setup.netRr = 1.2; });
  check("a risk veto rejects a unanimous panel", !(await panel(poor)) && (await path(poor.id)).endsWith("REJECTED"), await path(poor.id));
  check("a vetoed setup cannot be published", (await publish(poor)) === "NOT_APPROVED" && !(await paperOf(poor.id)));
  let illegal = false;
  try { await db.transaction((tx) => advance(tx, poor.id, ["ACTIVE"], "x")); } catch { illegal = true; }
  check("the database layer refuses an illegal move", illegal && (await path(poor.id)).endsWith("REJECTED"));
  await expireCandidates(Date.now() + 86_400_000);
  check("old setups expire", (await path(poor.id)).endsWith("EXPIRED") && (await path(old.id)).endsWith("EXPIRED"));
}

console.log("Lost data");
{
  const x = await setup("FFFUSDT");
  await panel(x);
  await publish(x);
  livePrices().delete("FFFUSDT");
  const real = stub.getKlines;
  stub.getKlines = async () => [];
  await db.update(t.signals).set({ lastUpdatedAt: new Date(Date.now() - 11 * 60_000) }).where(eq(t.signals.signalId, x.id));
  await monitorEntryValidity(s);
  check("a signal without prices is marked, not guessed", (await path(x.id)).endsWith("DATA_UNAVAILABLE"), await path(x.id));
  stub.getKlines = real;
  livePrices().set("FFFUSDT", { symbol: "FFFUSDT", price: 98, prevPrice: 98, direction: "FLAT", updatedAt: Date.now(), provider: "OTHER" });
  await db.update(t.signals).set({ lastUpdatedAt: new Date() }).where(eq(t.signals.signalId, x.id));
  await monitorEntryValidity(s);
  check("a price from another exchange is not used", (await db.select().from(t.signals).where(eq(t.signals.signalId, x.id)))[0].status === "SETUP_DETECTED");
  await endWaiting(x.id, "INVALIDATED", "test");
}

console.log("Reviews");
{
  const n = await reviewEnded();
  const rows = await db.select().from(t.tradeReviews);
  const kinds = Object.fromEntries(rows.map((r) => [r.signalId.split("-")[1], r.kind]));
  check("every ended signal is reviewed", n === 4 && kinds.AAAUSDT === "EXECUTED" && kinds.BBBUSDT === "CANCELLED" && ["EXPIRED", "UNFILLED"].includes(kinds.CCCUSDT) && kinds.FFFUSDT === "INVALIDATED", kinds);
  check("and only once", (await reviewEnded()) === 0 && (await db.select().from(t.tradeReviews)).length === 4);
  const review = rows.find((r) => r.signalId === a.id)!;
  check("the review holds the original decision", (review.original as { snapshotId: string }).snapshotId === a.snap.id && (review.original as { events: Array<{ to: string }> }).events.every((e) => !["ACTIVE", "CLOSED"].includes(e.to)), review.original);
  check("one loss proposes nothing", (await count(t.improvementProposals as never)) === 0);
}

console.log("Versions");
{
  const base = await activeVersion();
  const v = await propose({ source: "USER", params: { minScore: 85 }, hypothesis: "h", evidence: {}, ruleChange: {}, affected: "a", benefit: "b", cost: "c" }, base.id);
  const refuses = async (to: "APPROVED" | "ACTIVE" | "BACKTESTED", who: "USER" | "SYSTEM") => promote(v, to, who, "x").then(() => false, () => true);
  check("a proposal leaves the running version alone", (await activeVersion()).id === base.id && (await getEffectiveSettings()).minScore === s.minScore);
  check("it cannot jump to active", (await refuses("ACTIVE", "USER")) && (await refuses("APPROVED", "USER")));
  await promote(v, "BACKTESTED", "SYSTEM", "test");
  const early = await promote(v, "PAPER_VALIDATED", "SYSTEM", "test").then(() => "", (e: Error) => e.message);
  check("without forward paper evidence it stops there", /Forward paper window: 0 of 60/.test(early), early);
  // Synthetic closed paper trades behind a backdated proposal, only to pass the locked
  // 60-day, 100-trade gate. Removed again below; they are no result of any strategy.
  const DAY = 86_400_000, began = Date.now() - (FORWARD_GATE_DAYS + 1) * DAY;
  await db.update(t.improvementProposals).set({ createdAt: new Date(began) }).where(eq(t.improvementProposals.versionId, v));
  const evidence = [[v, 0.5], [base.id, 0.1]].flatMap(([version, r]) => Array.from({ length: FORWARD_GATE_TRADES }, (_, i) => ({ id: `GATE-FIXTURE-${version}-${i}`, version: version as string, r: r as number, at: new Date(began + DAY + i * 3_600_000) })));
  const [pattern] = await db.select().from(t.signalCandidates).where(eq(t.signalCandidates.signalId, a.id));
  await db.insert(t.signalCandidates).values(evidence.map((e) => ({ ...pattern, id: undefined, signalId: e.id })) as never);
  await db.insert(t.paperTrades).values(evidence.map((e) => ({
    signalId: e.id, strategyVersion: e.version, symbol: "GATEUSDT", direction: "LONG", tf: "1h", status: "CLOSED", equityBefore: 10_000, riskPct: 0.2, quantity: 1,
    plannedEntry: 100, plannedStop: 95, fillPrice: 100, exitPrice: 105, createdAt: e.at, openedAt: e.at, closedAt: new Date(e.at.getTime() + 3_600_000),
    fees: 0.1, slippage: 0.1, funding: 0, netPnl: e.r * 20, realizedR: e.r,
  })));
  await promote(v, "PAPER_VALIDATED", "SYSTEM", "test");
  check("the system cannot approve it", await refuses("APPROVED", "SYSTEM"));
  await promote(v, "APPROVED", "USER", "test");
  await promote(v, "ACTIVE", "USER", "test");
  const now = await getEffectiveSettings();
  check("after the operator's approval it runs", now.strategyVersion === v && now.minScore === 85);
  await promote(base.id, "ACTIVE", "USER", "Rolled back");
  check("a rollback restores the old rules", (await getEffectiveSettings()).minScore === s.minScore && (await getEffectiveSettings()).strategyVersion === base.id);
  await db.delete(t.paperTrades).where(eq(t.paperTrades.symbol, "GATEUSDT"));
  await db.delete(t.signalCandidates).where(inArray(t.signalCandidates.signalId, evidence.map((e) => e.id)));
  check("one version is active at a time", (await db.select().from(t.strategyVersions).where(eq(t.strategyVersions.stage, "ACTIVE"))).length === 1);
}

console.log("Claude, with a stand-in client");
{
  let calls = 0;
  const reply = (answer: (agent: string) => unknown) => setClaudeClient({ beta: { messages: { parse: async (p: { system: Array<{ text: string }> }) => {
    calls++;
    return { model: CLAUDE_MODEL, stop_reason: "end_turn", usage: { input_tokens: 1000, output_tokens: 100 }, parsed_output: answer(p.system[0].text) };
  } } } } as never);
  const on = { ...s, agents: { ...s.agents, useClaude: true, dailyBudgetUsd: 100 } };
  const good = { stance: "LONG", confidence: 80, summary: "Fine", evidence: [{ field: "symbol", meaning: "m", supports: "LONG" }, { field: "tf", meaning: "m", supports: "LONG" }], concerns: [], wouldChange: [] };
  const engines = async (id: string) => (await db.select().from(t.agentAssessments).where(eq(t.agentAssessments.signalId, id)));

  reply((prompt) => (prompt.includes("trategist") ? { decision: "WATCHLIST", rationale: "Wait" } : { ...good, summary: "Support at 77.77 holds" }));
  const x = await setup("GGGUSDT");
  await panel(x, on);
  const inv = await engines(x.id);
  check("an answer with a made-up number is replaced by the rules", inv.filter((r) => r.agent !== "STRATEGIST").every((r) => r.engine === "RULES" && r.fallbackReason?.includes("77.77")), inv.map((r) => r.fallbackReason));
  check("each call and its cost is stored", calls > 0 && (await count(t.modelInvocations as never)) === calls);

  const veto = await setup("HHHUSDT", (q) => { q.setup.netRr = 1; });
  const before = calls;
  await panel(veto, on);
  check("no call is spent on a vetoed setup", calls === before);

  const broke = await setup("IIIUSDT");
  await panel(broke, { ...on, agents: { ...on.agents, dailyBudgetUsd: 0.0001 } });
  check("over the budget nothing is called and the rules decide", calls === before && (await engines(broke.id)).some((r) => r.fallbackReason?.includes("budget")) && (await path(broke.id)).endsWith("APPROVED"));

  setClaudeClient({ beta: { messages: { parse: async () => { throw new Error("offline"); } } } } as never);
  const off = await setup("JJJUSDT");
  await panel(off, on);
  check("with Claude down the panel still decides", (await path(off.id)).endsWith("APPROVED") && (await engines(off.id)).every((r) => r.engine === "RULES"));
  setClaudeClient(null);
}

console.log("What the dashboard reads");
{
  const rows = await rankedSignals({ status: "ALL" });
  const order = rows.map((r) => r.score);
  check("the list is ranked and carries every setup", rows.length >= 9, order);
  check("rejected setups are never shown as enterable", rows.filter((r) => !["WAITING_ENTRY", "ACTIVE", "IN_POSITION"].includes(r.state)).every((r) => r.validity !== "VALID TO ENTER"), rows.map((r) => [r.state, r.validity]));
  const d = await dossier(a.id);
  check("a signal's file holds its whole history", Boolean(d && d.events.length === 7 && d.assessments.length === 6 && d.risk && d.paper && d.review), d && Object.keys(d));
  const p = await performance();
  check("only filled trades count as results", p.paper.trades === 1, p.paper);
}

console.log("Waking after a sleep");
{
  const { watchScans } = await import("../src/lib/engine/watch");
  const g = globalThis as { __scanWatch?: { startedAt: number; checkedAt: number; previousOk: number | null; warned: boolean } };
  const HOUR = 3_600_000, now = Date.now();
  const job = (at: number) => db.insert(t.scanJobs).values({ status: "COMPLETED", startedAt: new Date(at - 5000), completedAt: new Date(at), totalPairs: 1, totalTasks: 1, presetId: a.ctx.presetId, timeframes: ["1h", "4h"] } as never);
  const resumed = async () => (await db.select().from(t.alerts).where(inArray(t.alerts.type, ["SCAN_RESUMED", "SCAN_STALLED"]))).length;
  await db.delete(t.alerts).where(inArray(t.alerts.type, ["SCAN_RESUMED", "SCAN_STALLED"]));
  const start = await resumed();
  await job(now - 9 * HOUR);
  g.__scanWatch = { startedAt: now - 60_000, checkedAt: 0, previousOk: null, warned: false };
  await watchScans(now - 61_000);
  await job(now);
  await watchScans(now);
  check("a night of sleep is not a fault", (await resumed()) === start);
  g.__scanWatch = { startedAt: now - 9 * HOUR, checkedAt: 0, previousOk: now - 2 * HOUR, warned: false };
  await watchScans(now);
  check("two hours without scans while awake is", (await resumed()) === start + 1);
  delete g.__scanWatch;
  const [any] = await db.select().from(t.signals).limit(1);
  const { id: _id, ...copy } = any;
  const waiting = { ...copy, signalId: "SLEEP-TEST", symbol: "SSSUSDT", v3Exchange: null, v3InstrumentId: null, v3MarketType: null, v3QuoteCurrency: null, v3VenuePin: null, v3SignalCreatedAtMs: null, status: "SETUP_DETECTED", entryStatus: "WAITING_FOR_ENTRY", entryPrice: null, triggeredAt: null, exitAt: null, exitPrice: null, realizedR: null, confirmedAt: new Date(now), detectedAt: new Date(now), expiresAt: new Date(now + HOUR), lastUpdatedAt: new Date() };
  // A live signal always has its approved snapshot; without one it is never enterable.
  const [approved] = await db.select().from(t.signalCandidates).where(eq(t.signalCandidates.signalId, a.id));
  await db.insert(t.signalCandidates).values({ ...approved, signalId: "SLEEP-TEST", symbol: "SSSUSDT", state: "WAITING_ENTRY", v3Exchange: null, v3InstrumentId: null, v3VenuePin: null });
  await db.insert(t.signals).values(waiting);
  price("SSSUSDT", (any.entryZoneLow + any.entryZoneHigh) / 2);
  const look = async () => (await rankedSignals({ signalId: "SLEEP-TEST" }))[0];
  check("a signal that is followed can be entered", (await look()).actionable, (await look()).validity);
  await db.update(t.signals).set({ lastUpdatedAt: new Date(now - 8 * HOUR) }).where(eq(t.signals.signalId, "SLEEP-TEST"));
  check("one nobody followed overnight cannot, until its missed candles are read", !(await look()).actionable && (await look()).validity === "NO LIVE DATA", (await look()).validity);
  await db.delete(t.signals).where(eq(t.signals.signalId, "SLEEP-TEST"));
  await db.delete(t.signalCandidates).where(eq(t.signalCandidates.signalId, "SLEEP-TEST"));
}

console.log("Backup");
{
  const { exportBackup, restoreBackup } = await import("../src/lib/engine/backup");
  const file = JSON.parse(JSON.stringify(await exportBackup()));
  const text = JSON.stringify(file);
  check("a backup holds no secret", !/sk-ant|APP_PASSWORD|postgresql:/.test(text));
  const again = await restoreBackup(file);
  check("restoring over existing records changes nothing", again.added === 0 && !again.records);
  const readings = await db.$count(t.signalIndicatorSnapshots);
  await db.execute(sql`truncate signals, signal_indicator_snapshots, signal_candidates, market_snapshots, agent_assessments, agent_debates, risk_decisions, lifecycle_events, paper_trades, trade_reviews, improvement_proposals, strategy_events, strategy_versions, model_invocations, validation_runs restart identity cascade`);
  // The file says a later version is in use, and the new app has already made its own first one.
  const versions = file.records.strategyVersions as Array<{ id: string; stage: string }>;
  const [first, later] = [versions.find((v) => v.stage === "ACTIVE")!, versions.find((v) => v.stage === "RETIRED")!];
  [first.stage, later.stage] = ["RETIRED", "ACTIVE"];
  resetVersionCache();
  await activeVersion();
  const back = await restoreBackup(file);
  const inUse = await db.select().from(t.strategyVersions).where(eq(t.strategyVersions.stage, "ACTIVE"));
  check("the version in use comes from the file", inUse.length === 1 && inUse[0].id === later.id && (await activeVersion()).id === later.id, inUse);
  await db.update(t.strategyVersions).set({ stage: "RETIRED" }).where(eq(t.strategyVersions.id, later.id));
  await db.update(t.strategyVersions).set({ stage: "ACTIVE" }).where(eq(t.strategyVersions.id, first.id));
  resetVersionCache();
  const d = await dossier(a.id);
  check("into an empty database everything returns", back.records && back.added === file.signals.length && d?.events.length === 7 && d.review !== null && (await performance()).paper.trades === 1, back);
  check("with the indicator readings behind each signal", readings > 0 && (await db.$count(t.signalIndicatorSnapshots)) === readings, readings);
  const next = await setup("KKKUSDT");
  check("and new records can follow", await panel(next));
}

console.log("A change of exchange during a scan");
{
  const { runV3Scan } = await import("../src/lib/engine/v3scanner");
  const { getUniverse } = await import("../src/lib/engine/universe");
  const list = (names: string[]) => ({
    listInstruments: async () => names.map((x) => ({ symbol: x, providerSymbol: x, baseCoin: x.replace("USDT", ""), quoteCoin: "USDT", tickSize: 0.0001, pricePrecision: 4, status: "Trading", listedAt: null, market: "crypto", provider: "TEST" })),
    listTickers: async () => names.map((x) => ({ symbol: x, lastPrice: 100, volume24h: 1e7, turnover24h: 1e9, priceChangePct24h: 1, high24h: 101, low24h: 99, ts: Date.now() })),
  });
  const second = { ...stub, ...list(["AAAUSDT", "BBBUSDT"]), id: "SECOND", exchange: "SECOND" };
  let calls = 0;
  const first = { ...stub, ...list(["AAAUSDT", "BBBUSDT", "CCCUSDT"]), id: "FIRST", exchange: "FIRST", getKlines: async (a: Parameters<typeof stub.getKlines>[0]) => { if (++calls === 3) connect(second); return stub.getKlines(a); } };
  connect(first);
  const r = await runV3Scan();
  check("the pairs are read again from the new exchange", r.provider === "SECOND" && r.failedTasks === 0 && r.totalPairs === 2, [r.provider, r.failedTasks, r.totalPairs, r.errors.slice(0, 3)]);
  const jobs = await db.select().from(t.scanJobs).orderBy(asc(t.scanJobs.id));
  check("the broken scan says why it failed", /exchange changed/.test(jobs.at(-2)?.errorMessage ?? ""), jobs.at(-2)?.errorMessage);
  const pairs = (await getUniverse()).map((x) => x.symbol).sort();
  check("the list holds only the pairs of the last selection", pairs.join() === "AAAUSDT,BBBUSDT", pairs);
  connect(stub);
}

console.log("Reconnection");
{
  const sockets: Array<{ readyState: number; url: string; onopen?: () => void; onmessage?: (e: { data: string }) => void; onclose?: (() => void) | null; onerror?: (() => void) | null; close(): void; send(): void }> = [];
  class Fake {
    static OPEN = 1;
    readyState = 0;
    onclose: (() => void) | null = null;
    constructor(public url: string) {
      sockets.push(this as never);
      setTimeout(() => { this.readyState = 1; (this as unknown as { onopen?: () => void }).onopen?.(); }, 5);
    }
    send() {}
    close() { this.readyState = 3; this.onclose?.(); }
  }
  const [RealSocket, realFetch] = [globalThis.WebSocket, globalThis.fetch];
  globalThis.WebSocket = Fake as never;
  globalThis.fetch = (async () => { throw new Error("no network in this test"); }) as never;
  connect(binanceProvider);
  startPriceHub(["BTCUSDT"]);
  await wait(50);
  check("one socket is opened", sockets.length === 1 && sockets[0].url === "wss://fstream.binance.com/market/ws/!miniTicker@arr" && priceHubStats().connected, sockets.length);
  sockets[0].onmessage?.({ data: JSON.stringify([{ s: "BTCUSDT", c: "50000", E: 1 }]) });
  check("its prices carry the exchange", livePrice("BTCUSDT")?.price === 50000 && livePrice("BTCUSDT")?.provider === "BINANCE");
  sockets[0].onmessage?.({ data: "not json" });
  sockets[0].close();
  check("a lost connection is noticed", !priceHubStats().connected);
  await wait(3000);
  check("and replaced by itself", sockets.length === 2 && priceHubStats().connected, sockets.length);
  (g.__priceHub as { openedAt: number }).openedAt = Date.now() - 80_000;
  tickPriceHub();
  tickPriceHub();
  await wait(5000);
  check("a silent socket is replaced too", sockets.length === 3 && sockets[1].readyState === 3, sockets.length);
  connect({ ...stub, id: "TEST", exchange: "TEST" });
  await wait(5200);
  check("a change of exchange drops the old prices", livePrice("BTCUSDT") === undefined && priceHubStats().provider === "TEST", priceHubStats());

  const sent: string[] = [];
  Fake.prototype.send = function (m?: string) { sent.push(String(m)); } as never;
  connect(bybitProvider);
  setDesiredSymbols(["ONLYPIONEXUSDT", "BTCUSDT", "ETHUSDT"]);
  await wait(5200);
  const asked = sent.map((m) => JSON.parse(m) as { op: string; args?: string[] }).filter((m) => m.op === "subscribe");
  check("Bybit is asked for one pair at a time, so an unknown one spoils no other", asked.length === 3 && asked.every((m) => m.args?.length === 1), asked);
  const by = sockets.at(-1)!;
  const point = () => livePrice("BTCUSDT")!;
  by.onmessage?.({ data: JSON.stringify({ topic: "tickers.BTCUSDT", data: { symbol: "BTCUSDT", lastPrice: "87000" } }) });
  point().updatedAt = 1;
  by.onmessage?.({ data: JSON.stringify({ topic: "tickers.BTCUSDT", data: { symbol: "BTCUSDT", volume24h: "5" } }) });
  check("an update without a price confirms the last one", point().price === 87000 && Date.now() - point().updatedAt < 1000);
  globalThis.fetch = (async (u: string) => {
    if (!String(u).startsWith("https://api.pionex.com")) throw new Error("no network in this test");
    return new Response(JSON.stringify({ result: true, data: { tickers: [{ symbol: "BTC_USDT_PERP", time: 1, open: "1", close: "86900", high: "1", low: "1", volume: "1", amount: "1" }] } }));
  }) as never;
  await followElsewhere([{ symbol: "BTCUSDT", provider: "PIONEX" }, { symbol: "ETHUSDT", provider: "BYBIT" }]);
  check("a signal from another exchange keeps that exchange's price", livePriceOn("BTCUSDT", "PIONEX")?.price === 86900 && livePriceOn("BTCUSDT", "BYBIT")?.price === 87000);
  check("and never borrows one", livePriceOn("BTCUSDT", "OKX") === undefined);
  await followElsewhere([]);
  check("prices nobody needs are dropped", livePriceOn("BTCUSDT", "PIONEX") === undefined);
  {
    const { keepPausesInDatabase, loadPauses } = await import("../src/lib/providers/pauses");
    const { fetchJson, resetLimits } = await import("../src/lib/providers/http");
    const memory = globalThis as { __httpMemory?: unknown };
    let asked = 0;
    globalThis.fetch = (async () => { asked++; return new Response("{}", { status: 418, headers: { "retry-after": "3600" } }); }) as never;
    const ask = () => fetchJson({ host: "https://banned.test", path: "/", retries: 0 }).then(() => "", (e: Error) => e.message);
    keepPausesInDatabase();
    await ask();
    await wait(200);
    const kept = (await loadPauses())["banned.test"];
    // As after a restart: nothing in memory, only the database.
    resetLimits();
    delete memory.__httpMemory;
    keepPausesInDatabase();
    const again = await ask();
    check("a ban outlives a restart, and nothing is sent", asked === 1 && kept?.status === 418 && /Paused until .*HTTP 418/.test(again), [asked, kept, again]);
    await db.delete(t.appSettings).where(eq(t.appSettings.key, "exchange_pauses"));
    delete memory.__httpMemory;
    resetLimits();
  }
  globalThis.WebSocket = RealSocket;
  globalThis.fetch = realFetch;
}

console.log(`\n${passed} passed, ${failed} failed`);
await pool?.end?.();
process.exit(failed ? 1 : 0);
