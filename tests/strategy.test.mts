/** Strategy tests. Pure: no database, no network. Run: npm run test:strategy */
import "./env.mts";
import { DEFAULT_SETTINGS, PRESETS, TF_MS, type AppSettings } from "../src/lib/config";
import { buildSeries, evaluateConfluence, readLeg, type LegState } from "../src/lib/engine/confluence";
import { btcAlignment } from "../src/lib/engine/btc";
import { chanceDraws, compareWithChance, DRAWS, mergeDraws } from "../src/lib/engine/chance";
import { applyPresetToSettings } from "../src/lib/engine/presets";
import { htfSideLookup, replay, summarize, wilson, type ReplayTrade } from "../src/lib/engine/replay";
import { nextAlignedScan } from "../src/lib/engine/scheduler";
import { journalFile, mergeJournal } from "../src/components/trades";
import { addPrice, maxLeverage, openRisk, type OwnTrade, planChecks, type PlanInput, planOf, reached, resultAt, riskOf, summary, tradesCsv } from "../src/lib/livetrade";
import { roundToTick, tickDecimals } from "../src/lib/engine/signal";
import { blendedR, netRiskReward, newTrade, positionSize, stepTrade, stopNow, type PriceBar, type TradePlan } from "../src/lib/engine/trade";
import { evaluateEntryValidity, type StoredSignal } from "../src/lib/engine/validity";
import { fromPionexSymbol, toPionexSymbol } from "../src/lib/providers/pionex";
import { latestClosedOpenTime } from "../src/lib/engine/candles";
import { fromQuery, NO_FILTERS, runScreen, sortRows, toCsv, toQuery, type ScreenRow } from "../src/lib/screener";
import { marketOf } from "../src/lib/markets";
import { sanitizeSettingsPatch } from "../src/lib/settings-validator";
import { isStale } from "../src/lib/engine/watch";
import { readSignal, signalsCsv } from "../src/lib/engine/backup";
import { passwordMatches } from "../src/proxy";
import { findDivergences, fractalize } from "../src/lib/indicators/wavetrend";
import type { CandleLike } from "../src/lib/indicators/core";

let passed = 0;
let failed = 0;
function check(name: string, ok: boolean, detail: unknown = "") {
  if (ok) passed++;
  else failed++;
  console.log(`${ok ? "  ok  " : " FAIL "} ${name}${ok || detail === "" ? "" : ` -> ${JSON.stringify(detail)}`}`);
}
const near = (a: number | null, b: number, eps = 1e-9) => a !== null && Math.abs(a - b) < eps;

const s: AppSettings = applyPresetToSettings(PRESETS.intraday, DEFAULT_SETTINGS);
const HOUR = TF_MS["1h"];

/* ---------- synthetic market ---------- */
function rng(seed: number) {
  let x = seed;
  return () => ((x = (x * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff);
}
function market(n: number, seed: number, step = HOUR): CandleLike[] {
  const r = rng(seed);
  const out: CandleLike[] = [];
  let p = 1000;
  for (let i = 0; i < n; i++) {
    const drift = Math.sin(i / 90) * 1.2 + Math.sin(i / 17) * 1.5;
    const open = p;
    // Now and then a wide one-directional candle, as real markets print.
    const impulse = r() < 0.12 ? (r() < 0.5 ? -1 : 1) * (12 + r() * 14) : 0;
    const close = open + drift + (r() - 0.5) * 9 + impulse;
    const high = Math.max(open, close) + r() * 4;
    const low = Math.min(open, close) - r() * 4;
    out.push({ openTimeMs: i * step, closeTimeMs: (i + 1) * step - 1, open, high, low, close, volume: 100 + r() * 50 });
    p = close;
  }
  return out;
}

/* ---------- trade lifecycle ---------- */
console.log("Trade lifecycle");
const plan: TradePlan = { direction: "LONG", entry: 100, zoneLow: 99, zoneHigh: 101, stop: 90, tp: [110, 120, 130], confirmedMs: 0, entryExpiresMs: 4 * HOUR, maxHoldMs: 10 * HOUR };
const short: TradePlan = { ...plan, direction: "SHORT", stop: 110, tp: [90, 80, 70] };
const bar = (i: number, open: number, high: number, low: number, close: number): PriceBar => ({ openMs: i * HOUR, closeMs: (i + 1) * HOUR - 1, open, high, low, close });
const run = (p: TradePlan, bars: PriceBar[], cost = 0) => bars.reduce((st, b) => stepTrade(p, st, b, cost), newTrade());

let t = run(plan, [bar(0, 100, 105, 89, 95)]);
check("a stopped trade loses 1R", t.status === "STOP_LOSS_HIT" && near(t.r, -1), t);
t = run(plan, [bar(0, 100, 105, 89, 95)], 0.5);
check("costs are charged on losses", near(t.r, -1.05), t.r);
t = run(plan, [bar(0, 100, 131, 99, 130)]);
check("all three targets pay 0.5x1 + 0.25x2 + 0.25x3 = 1.75R", t.status === "TP3_HIT" && near(t.r, 1.75), t);
t = run(plan, [bar(0, 100, 111, 99, 109), bar(1, 109, 110, 99, 101)]);
check("TP1 then breakeven pays 0.5R", t.status === "CLOSED_BE" && near(t.r, 0.5), t);
t = run(plan, [bar(0, 100, 121, 99, 119), bar(1, 119, 119, 100, 101)]);
check("TP2 then breakeven pays 1R", t.status === "CLOSED_BE" && near(t.r, 1), t);
t = run(plan, [bar(0, 100, 112, 89, 111)]);
check("stop and target in one candle counts as the stop", t.status === "STOP_LOSS_HIT" && t.ambiguous && near(t.r, -1), t);
t = run(plan, [bar(0, 100, 104, 96, 97), bar(1, 85, 88, 84, 86)]);
check("a gap through the stop fills at the open", near(t.r, -1.5), t);
t = run(plan, [bar(0, 97, 98, 89, 95)]);
check("stop reached before entry is INVALIDATED, not a loss", t.status === "INVALIDATED" && t.r === null, t);
t = run(plan, [bar(0, 85, 86, 84, 85)]);
check("opening past the stop never opens a trade", t.status === "INVALIDATED" && t.r === null, t);
t = run(plan, [bar(0, 105, 112, 104, 111)]);
check("TP1 reached without entry is MISSED, not a win", t.status === "MISSED_ENTRY" && t.r === null, t);
t = run(plan, [0, 1, 2, 3, 4].map((i) => bar(i, 105, 106, 104, 105)));
check("an unfilled setup expires", t.status === "EXPIRED" && t.r === null, t);
t = run(plan, [bar(0, 105, 112, 100, 111)]);
check("a target in the candle that pulled back to the zone does not count", t.phase === "OPEN" && t.fill === 101 && t.tpHit === 0, t);
t = run(plan, Array.from({ length: 12 }, (_, i) => bar(i, 100, 105, 95, 104)));
check("an open trade closes at the time limit", t.status === "CLOSED_TIME" && near(t.r, 0), t);
const closed = run(plan, [bar(0, 100, 105, 89, 95)]);
check("a closed trade never changes", stepTrade(plan, closed, bar(1, 200, 200, 200, 200), 0) === closed);
t = run(short, [bar(0, 100, 101, 69, 70)]);
check("shorts mirror longs: full target", t.status === "TP3_HIT" && near(t.r, 1.75), t);
t = run(short, [bar(0, 100, 111, 95, 105)]);
check("shorts mirror longs: stop", t.status === "STOP_LOSS_HIT" && near(t.r, -1), t);
check("net reward to risk includes costs on both sides", near(netRiskReward(100, 99, 103, 0.2), 2.8 / 1.2));
check("blendedR of an untouched exit at entry is minus the cost", near(blendedR(plan, 100, 0, 100, 0.19), -0.019));

/* ---------- trailing stop ---------- */
console.log("Trailing stop after TP1");
const trailing: TradePlan = { ...plan, trail: 15 };
t = run(trailing, [bar(0, 100, 111, 99, 109), bar(1, 109, 110, 99, 101)]);
check("too little gain to trail: the rest closes at entry", t.status === "CLOSED_BE" && near(t.r, 0.5), t);
t = run(trailing, [bar(0, 100, 111, 99, 110), bar(1, 110, 140, 109, 138), bar(2, 138, 139, 120, 121)]);
check("the rest closes 15 below the best price: 0.5x1 + 0.5x2.5", t.status === "CLOSED_TRAIL" && near(t.r, 1.75) && t.exit === 125, t);
t = run(trailing, [bar(0, 100, 111, 99, 110), bar(1, 110, 190, 109, 188)]);
check("TP2 and TP3 do not close anything", t.phase === "OPEN" && t.tpHit === 1, t);
check("the stop only moves in the trade's favour", stopNow(trailing, t) === 175 && stopNow(trailing, stepTrade(trailing, t, bar(2, 188, 189, 180, 181), 0)) === 175);
t = run(trailing, [bar(0, 100, 111, 99, 110), bar(1, 110, 140, 109, 138), bar(2, 118, 119, 110, 112)]);
check("a gap through the trailing stop fills at the open", t.exit === 118, t);
t = run({ ...short, trail: 15 }, [bar(0, 100, 101, 89, 90), bar(1, 90, 91, 60, 62), bar(2, 62, 80, 61, 79)]);
check("shorts mirror longs", t.status === "CLOSED_TRAIL" && t.exit === 75 && near(t.r, 1.75), t);
check("before TP1 the first stop stands", stopNow(trailing, run(trailing, [bar(0, 100, 109, 99, 108)])) === 90);

console.log("Position size");
{
  const p = positionSize(1000, 1, 100, 95, 0.2);
  check("the stop loses the chosen share, costs included", p !== null && near(p.quantity * (5 + 0.2), 10) && near(p.lossAtStop, 10), p);
  check("a tight stop shows the leverage it needs", near(positionSize(1000, 1, 100, 99.8, 0)?.leverage as number, 5));
  check("bad input gives no size", [positionSize(0, 1, 100, 95, 0), positionSize(1000, NaN, 100, 95, 0), positionSize(1000, 1, 100, 100, 0)].every((x) => x === null));
}

console.log("Markets, settings and records");
check("coins", ["BTCUSDT", "AVAXUSDT", "TRXUSDT", "SPXUSDT", "SNXUSDT", "1000XUSDT", "0GUSDT", "PEPEUSDT"].every((x) => marketOf(x) === "crypto"));
check("shares, share funds and revised contracts", ["AAPLXUSDT", "QQQXUSDT", "MUXUSDT", "SNDKXV1USDT", "8SNDKXUSDT", "OPENAIUSDT"].every((x) => marketOf(x) === "stock"));
check("commodities", ["XAUUSDT", "WTIUSDT", "BRENTOILUSDT", "XAGUSDT"].every((x) => marketOf(x) === "commodity"));
check("defaults: crypto only, H1/H4 production signals, M15 research opt-in, two per side, trailing 3 ATR", s.markets.crypto && !s.markets.stock && !s.markets.commodity && s.signalTimeframes.join() === "1h,4h" && s.research.allowM15 === false && s.maxOpenPerSide === 2 && s.trailAtr === 3);
check("at least one market must stay on", sanitizeSettingsPatch({ markets: { crypto: false, stock: false, commodity: false } }).rejected.length === 1);
check("the new settings are accepted and bounded", JSON.stringify(sanitizeSettingsPatch({ trailAtr: 99, maxOpenPerSide: 3.4 })) === JSON.stringify({ patch: { trailAtr: 20, maxOpenPerSide: 3 }, rejected: [] }));
check("scans count as stopped only after the limit", !isStale(0, 15 * 60_000, 15) && isStale(0, 15 * 60_000 + 1, 15) && !isStale(null, 1e12, 15) && !isStale(0, 1e12, 0));
check("a backup row without its required values is refused", readSignal({ symbol: "BTCUSDT" }) === null && readSignal(null) === null);
check("CSV has equal columns", signalsCsv([]).trim().split(",").length === 21);

/* ---------- live view ---------- */
console.log("Live signal state");
const sig: StoredSignal = {
  direction: "LONG", entryTf: "1h", triggerPrice: 100, entryZoneLow: 99, entryZoneHigh: 101, entryPrice: null, stopLoss: 90, tp1: 110, tp2: 120, tp3: 130,
  entryStatus: "WAITING_FOR_ENTRY", confirmedAt: new Date(0), detectedAt: new Date(0), triggeredAt: null, expiresAt: new Date(4 * HOUR), exitAt: null, exitPrice: null, realizedR: null, maxFavorableR: null, maxAdverseR: null,
};
check("price in the zone is a valid entry", evaluateEntryValidity(sig, 100, s, HOUR).entryStatus === "VALID_ENTRY");
check("price above the zone waits", evaluateEntryValidity(sig, 105, s, HOUR).entryStatus === "WAITING_FOR_ENTRY");
check("no live price concludes nothing", evaluateEntryValidity(sig, null, s, 100 * HOUR).entryStatus === "WAITING_FOR_ENTRY");
const active: StoredSignal = { ...sig, entryStatus: "ACTIVE", triggeredAt: new Date(HOUR), entryPrice: 100 };
check("an active trade far from entry stays active", evaluateEntryValidity(active, 108, s, 9 * HOUR).entryStatus === "ACTIVE");
check("after TP1 a return to entry closes at breakeven", evaluateEntryValidity({ ...active, entryStatus: "TP1_HIT" }, 99.9, s, 2 * HOUR).entryStatus === "CLOSED_BE");

/* ---------- Pine parity ---------- */
console.log("VuManChu divergence against a direct Pine transcription");
{
  const m = market(900, 7);
  const v = buildSeries(m, s).vmc.wt2;
  const hi = m.map((c) => c.high);
  const lo = m.map((c) => c.low);
  // f_findDivs, line by line: valuewhen(cond, x, 0) is a running value, [2] looks two bars back.
  const pine = (top: number, bot: number) => {
    const fz = fractalize(v);
    const n = v.length;
    const vTop: number[] = [], pTop: number[] = [], vBot: number[] = [], pBot: number[] = [];
    const bear: boolean[] = [], bull: boolean[] = [];
    for (let i = 0; i < n; i++) {
      const fTop = fz[i] > 0 && v[i - 2] >= top;
      const fBot = fz[i] < 0 && v[i - 2] <= bot;
      vTop[i] = fTop ? v[i - 2] : (vTop[i - 1] ?? NaN);
      pTop[i] = fTop ? hi[i - 2] : (pTop[i - 1] ?? NaN);
      vBot[i] = fBot ? v[i - 2] : (vBot[i - 1] ?? NaN);
      pBot[i] = fBot ? lo[i - 2] : (pBot[i - 1] ?? NaN);
      bear[i] = fTop && hi[i - 2] > pTop[i - 2] && v[i - 2] < vTop[i - 2];
      bull[i] = fBot && lo[i - 2] < pBot[i - 2] && v[i - 2] > vBot[i - 2];
    }
    return { bear, bull };
  };
  for (const [top, bot] of [[45, -65], [15, -40], [0, 0]]) {
    const a = findDivergences(v, hi, lo, top, bot, true);
    const b = pine(top, bot);
    const count = b.bull.filter(Boolean).length + b.bear.filter(Boolean).length;
    check(`limits ${top}/${bot}: ${count} divergences match`, a.bullDiv.every((x, i) => x === b.bull[i]) && a.bearDiv.every((x, i) => x === b.bear[i]));
  }
}

/* ---------- causality ---------- */
console.log("No repainting, no lookahead");
{
  const m = market(700, 11);
  const full = buildSeries(m, s);
  let diffs = 0;
  let anchors = 0;
  for (let i = 300; i < 700; i += 7) {
    const cut = buildSeries(m.slice(0, i + 1), s);
    for (const d of ["LONG", "SHORT"] as const) {
      const a = readLeg(full, i, d, s);
      if (a.smc.anchorMs !== null) anchors++;
      if (JSON.stringify(a) !== JSON.stringify(readLeg(cut, i, d, s))) diffs++;
    }
  }
  check(`later candles never change an earlier reading (${anchors} with an SMC signal)`, diffs === 0 && anchors > 0, { diffs, anchors });
  const side = htfSideLookup(m, s);
  const reference = buildSeries(m, s).ema;
  check("a higher frame still open is ignored", side(m[400].closeTimeMs - 1) === Math.sign(m[399].close - reference[399]));
  check("a higher frame counts once it has closed", side(m[400].closeTimeMs) === Math.sign(m[400].close - reference[400]));
}

/* ---------- bitcoin label ---------- */
console.log("The Bitcoin label");
{
  const btc = market(700, 11);
  const above = buildSeries(btc, s).ema.map((e, i) => btc[i].close > e);
  const up = above.lastIndexOf(true);
  const down = above.lastIndexOf(false);
  const label = (symbol: string, d: "LONG" | "SHORT", i: number, list = btc) => btcAlignment(symbol, d, list, btc[i].closeTimeMs, s);
  check("the sample has Bitcoin on both sides of EMA200", up > s.confluence.emaWarmupBars && down > s.confluence.emaWarmupBars, { up, down });
  check("Bitcoin above EMA200: longs go with it, shorts against", label("ETHUSDT", "LONG", up) === "WITH" && label("ETHUSDT", "SHORT", up) === "AGAINST");
  check("Bitcoin below EMA200: shorts go with it, longs against", label("ETHUSDT", "SHORT", down) === "WITH" && label("ETHUSDT", "LONG", down) === "AGAINST");
  check("later Bitcoin candles do not change the label", [up, down].every((i) => label("ETHUSDT", "LONG", i) === label("ETHUSDT", "LONG", i, btc.slice(0, i + 1))));
  check("Bitcoin's own signals have no label", label("BTCUSDT", "LONG", up) === null);
  check("no label without Bitcoin's candle for that moment", label("ETHUSDT", "LONG", 699, btc.slice(0, 699)) === null && label("ETHUSDT", "LONG", 699, []) === null);
  check("no label before EMA200 is ready", label("ETHUSDT", "LONG", 50) === null);
}

/* ---------- symmetry ---------- */
console.log("Long and short are treated alike");
{
  const m = market(900, 23);
  const mirrored = m.map((c) => ({ ...c, open: 4000 - c.open, high: 4000 - c.low, low: 4000 - c.high, close: 4000 - c.close }));
  // The scripts' divergence levels and money-flow offset are lopsided, so only the rest is compared.
  const cfg: AppSettings = { ...s, asi: { ...s.asi, limitMoveMode: "none" } };
  const a = buildSeries(m, cfg);
  const b = buildSeries(mirrored, cfg);
  let bad = 0;
  let seen = 0;
  for (let i = 280; i < 900; i++) {
    const l = readLeg(a, i, "LONG", cfg);
    const r = readLeg(b, i, "SHORT", cfg);
    if (l.smc.age !== null) seen++;
    if (l.smc.age !== r.smc.age || l.smc.trendAgrees !== r.smc.trendAgrees || l.ema.side !== -r.ema.side || l.macd.agrees !== r.macd.agrees || l.asi.agrees !== r.asi.agrees || l.vmc.momentum !== r.vmc.momentum) bad++;
  }
  check(`a mirrored market gives the mirrored reading (${seen} SMC longs)`, bad === 0 && seen > 0, { bad, seen });
}

/* ---------- gates ---------- */
console.log("Confluence gates");
const good = (direction: "LONG" | "SHORT"): LegState => {
  const k = direction === "LONG" ? 1 : -1;
  return {
    direction, bars: 499, close: 100, openTimeMs: 0, closeTimeMs: HOUR - 1, atr: 1, atrPct: 1,
    smc: { age: 0, trendAgrees: true, choch: false, fvg: false, anchorMs: 0, invalidation: 100 - k * 1 },
    vmc: { trigger: "CROSS", age: 4, momentum: true, opposingDivergence: false, goldDot: false, moneyFlow: false, wt1: k, wt2: 0 },
    ema: { value: 100 - k * 5, side: k }, macd: { value: k, signal: 0, agrees: true, expanding: false }, asi: { value: k, average: 0, agrees: true, rising: false }, turned: false,
    features: { ema20: 100 - k, ema50: 100 - k * 3, ema200: 100 - k * 5, emaStack: k, slopeAtr: k, rsi: 50 + k * 8, bbPos: 0.5 + k * 0.2, bbWidthPct: 3, relVolume: 1.5, volumeBalance: k * 0.4, atrRank: 0.5, swing: direction === "LONG" ? "HH_HL" : "LH_LL", rangePos: 0.5 - k * 0.2, stretchAtr: k * 0.5 },
  };
};
for (const d of ["LONG", "SHORT"] as const) {
  const k = d === "LONG" ? 1 : -1;
  const htf = [{ tf: "4h" as const, side: k }];
  const evalLeg = (patch: Partial<LegState>, h = htf, cfg = s) => evaluateConfluence({ ...good(d), ...patch }, "1h", h, cfg);
  const fails = (r: ReturnType<typeof evalLeg>) => r.gates.filter((g) => !g.pass).map((g) => g.name);
  const g = good(d);
  const ok = evalLeg({});
  check(`${d}: a full setup passes with score ${ok.score}`, ok.pass && ok.score >= s.minScore, fails(ok));
  check(`${d}: stop is the swept extreme plus 0.5 ATR`, near(ok.stop, 100 - k * 1.5) && near(ok.tp[2], 100 + k * 4.5), ok.stop);
  const only = (r: ReturnType<typeof evalLeg>, name: string) => !r.pass && fails(r).some((n) => n.startsWith(name));
  check(`${d}: no SMC signal blocks`, only(evalLeg({ smc: { ...g.smc, age: null, anchorMs: null, invalidation: null } }), "Ultimate SMC"));
  check(`${d}: no VuManChu trigger blocks`, only(evalLeg({ vmc: { ...g.vmc, trigger: null, age: null } }), "VuManChu"));
  check(`${d}: an opposing divergence blocks`, only(evalLeg({ vmc: { ...g.vmc, opposingDivergence: true } }), "VuManChu"));
  check(`${d}: wrong side of EMA200 blocks`, only(evalLeg({ ema: { value: 100 + k * 5, side: -k } }), "EMA200"));
  check(`${d}: MACD against blocks`, only(evalLeg({ macd: { ...g.macd, agrees: false } }), "MACD"));
  check(`${d}: ASI against blocks`, only(evalLeg({ asi: { ...g.asi, agrees: false } }), "ASI"));
  check(`${d}: extreme ATR blocks`, only(evalLeg({ atrPct: 9 }), "ATR"));
  check(`${d}: higher frame against blocks`, only(evalLeg({}, [{ tf: "4h", side: -k }]), "Higher"));
  check(`${d}: missing higher frame blocks`, only(evalLeg({}, [{ tf: "4h", side: 0 }]), "Higher"));
  check(`${d}: a stop beyond 3 ATR blocks`, only(evalLeg({ smc: { ...g.smc, invalidation: 100 - k * 4 } }), "Stop"));
  check(`${d}: costs that eat the reward block`, only(evalLeg({ atr: 0.1, smc: { ...g.smc, invalidation: 100 - k * 0.1 } }), "Reward"));
  check(`${d}: too few candles blocks`, only(evalLeg({ bars: 100, ema: { value: NaN, side: 0 } }), "Data"));
  const two = { ...s, confluence: { ...s.confluence, minConfirmations: 2 } };
  check(`${d}: with 2 of 3 required, one disagreement is allowed`, evalLeg({ asi: { ...g.asi, agrees: false } }, htf, two).gates.find((x) => x.name.startsWith("ASI"))!.pass);
}
check("a gold dot blocks longs only", !evaluateConfluence({ ...good("LONG"), vmc: { ...good("LONG").vmc, goldDot: true } }, "1h", [{ tf: "4h", side: 1 }], s).pass && evaluateConfluence({ ...good("SHORT"), vmc: { ...good("SHORT").vmc, goldDot: true } }, "1h", [{ tf: "4h", side: -1 }], s).pass);
check("the six score weights sum to 100", Object.values(DEFAULT_SETTINGS.scoreWeights).reduce((a, b) => a + b, 0) === 100);

/* ---------- replay ---------- */
console.log("Replay");
{
  const m = market(6000, 5);
  const h4: CandleLike[] = [];
  for (let i = 0; i + 4 <= m.length; i += 4) {
    const g = m.slice(i, i + 4);
    h4.push({ openTimeMs: g[0].openTimeMs, closeTimeMs: g[3].closeTimeMs, open: g[0].open, close: g[3].close, high: Math.max(...g.map((c) => c.high)), low: Math.min(...g.map((c) => c.low)), volume: 1 });
  }
  const loose: AppSettings = { ...s, minScore: 0, minRiskReward: 0, maxStopAtrMultiple: 20 };
  const r = replay({ symbol: "TEST", tf: "1h", candles: m, htf: { "4h": h4 }, settings: loose });
  const x = summarize(r, loose, 0, m[m.length - 1].closeTimeMs);
  check(`trades were produced (${r.trades.length})`, r.trades.length > 5, r.funnel);
  check("losses lower the total", x.losses === 0 || r.trades.filter((a) => a.status === "STOP_LOSS_HIT").every((a) => a.r <= -1), x);
  check("every setup is accounted for", x.totalSignals === x.closedTrades + x.unfilled + x.openAtEnd, x);
  check("every trade is a win, a loss or a time exit", x.closedTrades === x.wins + x.losses + x.timeExits);
  check("entries come after the signal candle", r.trades.every((a) => a.entryMs >= a.signalMs));
  const sorted = [...r.trades].sort((a, b) => a.entryMs - b.entryMs);
  check("positions never overlap", sorted.every((a, i) => i === 0 || a.entryMs >= sorted[i - 1].exitMs));
  check("the funnel only narrows", r.funnel.every((f, i) => i === 0 || f.count <= r.funnel[i - 1].count), r.funnel);
  const buildAtr = buildSeries(m, loose).atr;
  const half = replay({ symbol: "TEST", tf: "1h", candles: m.slice(0, 4000), htf: { "4h": h4.slice(0, 1000) }, settings: loose });
  const key = (a: ReplayTrade) => `${a.signalMs}:${a.r}`;
  check("adding later data does not change earlier trades", half.trades.every((a, i) => key(a) === key(r.trades[i])), half.trades.length);
  const plans = r.trades.map((a) => {
    const index = m.findIndex((c) => c.closeTimeMs + 1 === a.signalMs);
    const tol = loose.entryToleranceAtr * buildAtr[index];
    const entry = m[index].close;
    return { index, plan: { direction: a.direction, entry, zoneLow: entry - tol, zoneHigh: entry + tol, stop: a.stop, tp: a.tp, confirmedMs: a.signalMs, entryExpiresMs: a.signalMs + loose.entryExpiryCandles * HOUR, maxHoldMs: loose.maxHoldBars * HOUR, trail: loose.trailAtr * buildAtr[index] } };
  });
  const still = chanceDraws(m, buildAtr, plans, 0, loose, [0]);
  check("setups moved by nothing give the strategy's own result", still.counts[0] === r.trades.length && near(still.sums[0], x.totalR), [still, x.totalR]);
  check("the comparison is repeatable and complete", r.chance?.sums.length === DRAWS && r.chance.counts.every((n) => n > 0 && n <= x.totalSignals), r.chance?.counts.slice(0, 5));
  check("without the higher frame there are no trades", replay({ symbol: "TEST", tf: "1h", candles: m, htf: {}, settings: loose }).trades.length === 0);
}
{
  const mk = (r: number, tpHit: number, status: string, i: number): ReplayTrade => ({ symbol: "X", direction: "LONG", signalMs: i, entryMs: i, exitMs: i + 1, entry: 1, stop: 0.9, tp: [1, 1, 1], exit: 1, status, tpHit, r, mfe: 0, mae: 0, score: 80, holdBars: 1, ambiguous: false });
  const x = summarize({ trades: [mk(1.5, 3, "TP3_HIT", 0), mk(-1, 0, "STOP_LOSS_HIT", 1), mk(-1, 0, "STOP_LOSS_HIT", 2), mk(0.2, 0, "CLOSED_TIME", 3)], signals: 4, unfilled: 0, openAtEnd: 0, funnel: [] }, s, 0, 10);
  check("known trades: win rate 33.3%, PF 0.85, drawdown 2R, total -0.3R", near(x.winRateTp1, 100 / 3) && near(x.profitFactor, 0.85) && near(x.maxDrawdownR, 2) && near(x.totalR, -0.3), x);
  check("Wilson interval for 10 of 20 is about 30% to 70%", near(wilson(10, 20)![0], 29.93, 0.01) && near(wilson(10, 20)![1], 70.07, 0.01), wilson(10, 20));
}

console.log("Comparison with chance");
{
  const a = { sums: [1, -2, 0, 4], counts: [2, 2, 0, 2] };
  const c = compareWithChance(0.5, a)!;
  check("averages skip empty draws and ties count as as good", c.averages.join() === "-1,0.5,2" && near(c.mean, 0.5) && near(c.asGood, 2 / 3), c);
  check("pairs add up", JSON.stringify(mergeDraws([a, a])) === JSON.stringify({ sums: [2, -4, 0, 8], counts: [4, 4, 0, 4] }));
  check("a pair without draws means no comparison", mergeDraws([a, null]) === null && mergeDraws([]) === null && compareWithChance(1, null) === null);
}

console.log("Chance cost provenance");
{
  const at = (i: number, open: number, high: number, low: number, close: number): CandleLike => ({
    openTimeMs: i * HOUR, closeTimeMs: (i + 1) * HOUR - 1, open, high, low, close, volume: 1,
  });
  const candles = [at(0, 100, 101, 99, 100), at(1, 100, 102, 99, 101), at(2, 101, 105, 100, 102), at(3, 102, 103, 89, 100), at(4, 100, 101, 99, 100)];
  const zeroPlan: TradePlan = { ...plan, confirmedMs: HOUR, entryExpiresMs: 10 * HOUR, maxHoldMs: 10 * HOUR };
  const seen: number[] = [];
  const zero = chanceDraws(candles, [1, 2, 3, 4, 5], [{ index: 0, plan: zeroPlan }], 0, s, [0], (_p, _b, _state, signalIndex) => {
    seen.push(signalIndex);
    return { totalPct: signalIndex === 0 ? 0.2 : 50 } as never;
  });
  check("zero shift keeps the signal candle for the whole trade", seen.join() === "0" && zero.counts[0] === 1 && near(zero.sums[0], -1.02), { seen, zero });
}

/* ---------- screener ---------- */
console.log("Screener");
{
  type Patch = { reading?: Partial<ScreenRow["detail"]["reading"]>; row?: Partial<ScreenRow>; gates?: string[]; setup?: boolean };
  const mk = (symbol: string, p: Patch = {}): ScreenRow => ({
    symbol, timeframe: "1h", action: "WAIT", score: 50, entryStatus: null, checkedAt: "2026-01-01T00:00:00Z", change24h: 1, turnover24h: 1e7, ...p.row,
    detail: {
      direction: "LONG", setup: p.setup ?? false, price: 1, stopLoss: null, tp3: null, netRr: null,
      gates: ["Ultimate SMC", "VuManChu Cipher B"].map((name) => ({ name, pass: p.gates?.includes(name) ?? false, reason: "" })),
      reading: { trend: "BULLISH", frames: { "1d": "BULLISH", "4h": "BULLISH", "1h": "BULLISH", "15m": "BEARISH" }, ema: { side: 1, distancePct: 2 }, smc: { structure: null, signal: null }, wt: { wt1: 0, wt2: 0 }, cipher: null, divergence: null, macd: 1, asi: -1, atrPct: 1, closeTimeMs: 0, ...p.reading },
    },
  });
  const L = { overbought: 53, oversold: -53 };
  const rows = [
    mk("AUSDT", { reading: { wt: { wt1: -53, wt2: -50 } }, row: { score: 10 } }),
    mk("BUSDT", { reading: { wt: { wt1: 53, wt2: 50 }, macd: -1 }, row: { change24h: null, score: 90, turnover24h: 6e7 } }),
    mk("CUSDT", { gates: ["Ultimate SMC", "VuManChu Cipher B"], setup: true, reading: { frames: { "1d": "BEARISH", "4h": "BEARISH", "1h": "BEARISH", "15m": "BEARISH" }, trend: "BEARISH", ema: { side: -1, distancePct: -3 } }, row: { change24h: -4, timeframe: "4h" } }),
    mk("DUSDT", { gates: ["Ultimate SMC"], reading: { ema: { side: 0, distancePct: null }, atrPct: null, wt: { wt1: null, wt2: null }, frames: { "4h": "BULLISH" } } }),
  ];
  const names = (f: object) => runScreen(rows, { ...NO_FILTERS, ...f }, L).rows.map((r) => r.symbol[0]).join("");
  check("quick screens", names({}) === "ABCD" && names({ screen: "setup" }) === "C" && names({ screen: "primaries" }) === "C" && names({ screen: "oversold" }) === "A" && names({ screen: "overbought" }) === "B", names({ screen: "primaries" }));
  check("aligned needs all four timeframes", names({ screen: "aligned" }) === "C", names({ screen: "aligned" }));
  check("filters combine", names({ macd: "up", ema: "above" }) === "A" && names({ tf: "4h" }) === "C" && names({ minTurnover: 50 }) === "B" && names({ find: " b" }) === "B" && names({ trend: "BEARISH" }) === "C");
  check("a missing EMA200 is neither above nor below, a missing ATR never passes a minimum", !names({ ema: "above" }).includes("D") && !names({ ema: "below" }).includes("D") && !names({ minAtr: 0.5 }).includes("D"));
  check("counts follow the filters", runScreen(rows, { ...NO_FILTERS, tf: "4h", screen: "oversold" }, L).counts.setup === 1 && runScreen(rows, { ...NO_FILTERS, tf: "1h" }, L).counts.setup === 0);
  const order = (key: "change" | "score", dir: 1 | -1) => sortRows(rows, { key, dir }).map((r) => r.symbol[0]).join("");
  check("missing values sort last both ways", order("change", 1).endsWith("B") && order("change", -1).endsWith("B") && order("change", 1).startsWith("C"), order("change", 1));
  check("score sorts high to low", order("score", -1) === "BCDA" || order("score", -1) === "BDCA", order("score", -1));
  const f = { ...NO_FILTERS, screen: "oversold" as const, tf: "4h" as const, minAtr: 2, find: "BTC" };
  const back = fromQuery(Object.fromEntries(new URLSearchParams(toQuery(f, { key: "wt", dir: 1 }))));
  check("a link restores the screen", JSON.stringify(back) === JSON.stringify({ filters: f, sort: { key: "wt", dir: 1 } }), back);
  check("a bad link falls back to defaults", JSON.stringify(fromQuery({ screen: "x", tf: "9h", minAtr: "-4", sort: "toString.asc", trend: ["a"] })) === JSON.stringify({ filters: NO_FILTERS, sort: { key: "score", dir: -1 } }));
  const csv = toCsv(rows).trim().split("\n");
  check("CSV has a header, one line per chart and equal columns", csv.length === 5 && csv.every((l) => l.split(",").length === csv[0].split(",").length));
}

/* ---------- small pieces ---------- */
console.log("Data helpers");
check("tick 0.0000001 keeps its decimals", tickDecimals(1e-7) === 7 && roundToTick(0.00001234567, 1e-7, "down") === 0.0000123);
check("a price already on a tick does not move", roundToTick(0.3, 0.1, "up") === 0.3 && roundToTick(0.3, 0.1, "down") === 0.3);
check("Pionex symbols convert both ways", toPionexSymbol("BTCUSDT") === "BTC_USDT_PERP" && fromPionexSymbol("BTC_USDT_PERP") === "BTCUSDT" && fromPionexSymbol("BTC_USDC_PERP") === null);
check("at 12:00:05 the newest closed 1h candle opened at 11:00", latestClosedOpenTime("1h", 12 * HOUR + 5_000) === 11 * HOUR);
check("at 12:00:01 the exchange may not have published it yet", latestClosedOpenTime("1h", 12 * HOUR + 1_000) === 10 * HOUR);
check("scans start 5 s after each 5-minute mark", nextAlignedScan(0, 300) === 5_000 && nextAlignedScan(6_000, 300) === 305_000 && nextAlignedScan(299_000, 300) === 305_000);

{
  const basic = (v: string) => `Basic ${Buffer.from(v).toString("base64")}`;
  check("the password works with any user name, colons included", passwordMatches(basic("me:a:b"), "a:b") && passwordMatches(basic(":a:b"), "a:b"));
  check("anything else is refused", ![null, "", "Bearer x", basic("me:"), basic("me:A:b"), basic("a:b:c")].some((h) => passwordMatches(h, "a:b")));
}

console.log("The trader's own trades");
{
  const own: OwnTrade = { id: "1", symbol: "SOLUSDT", direction: "LONG", entry: 100, stop: 98, target: 104, quantity: 2, costPct: 0.2, riskUsdt: riskOf(100, 98, 2, 0.2), openedAt: 0 };
  const down: OwnTrade = { ...own, direction: "SHORT", stop: 102, target: 96 };
  check("risk is the stop distance and the costs", near(own.riskUsdt, 4.4));
  check("a trade at its stop is worth -1R", near(resultAt(own, 98).r, -1) && near(resultAt(down, 102).r, -1));
  check("a short gains when the price falls", near(resultAt(down, 96).usdt, 7.6));
  check("costs count from the first second", near(resultAt(own, 100).usdt, -0.4));
  check("a stop beyond the entry leaves nothing to lose", openRisk({ ...own, stop: 101 }) === 0 && near(openRisk(own), 4.4));
  check("moving the stop does not change 1R", near(resultAt({ ...own, stop: 99 }, 104).r, 7.6 / 4.4));
  check("the stop and the target are noticed on both sides", reached(own, 98) === "STOP" && reached(own, 104) === "TARGET" && reached(own, 100) === null && reached(down, 102) === "STOP" && reached(down, 95) === "TARGET");
  const sum = summary([{ ...own, exit: 104 }, { ...own, exit: 98 }, own]);
  check("the record counts closed trades only", sum.count === 2 && sum.wins === 1 && near(sum.usdt, 3.2) && near(sum.averageR, (7.6 / 4.4 - 1) / 2), sum);
  const copy = journalFile([own, { ...own, id: "closed", exit: own.entry, closedAt: 2, lesson: "x" }]);
  const back = mergeJournal(copy, [{ ...own, stop: own.stop / 2 }]);
  check("a copy of the notes adds what is missing and changes nothing", back?.added === 1 && back.list.length === 2 && back.list[0].stop === own.stop / 2 && back.list[1].lesson === "x", back);
  check("a damaged trade or another file is refused", mergeJournal(journalFile([{ ...own, entry: NaN }]), [])?.refused === 1 && mergeJournal("{}", []) === null && mergeJournal("no", []) === null);
  check("a note cannot become a formula", tradesCsv([{ ...own, lesson: '=1+"1"' }]).endsWith(`"'=1+""1"""`));

  const bar0 = { time: 900, open: 10, high: 11, low: 9, close: 10 };
  check("a price moves the open candle", JSON.stringify(addPrice(bar0, 12, 1_000_000, 900_000)) === JSON.stringify({ time: 900, open: 10, high: 12, low: 9, close: 12 }));
  check("the next candle starts by itself", addPrice(bar0, 12, 1_800_000, 900_000)?.time === 1800);
  check("an older candle is never changed", addPrice(bar0, 12, 100, 900_000) === null);

  const p: PlanInput = { live: true, source: "Bybit", price: 100, direction: "LONG", entry: 100, stop: 98, target: 104, equity: 1000, riskPct: 0.5, openRiskUsdt: 0, costPct: 0.2, atr: 1.3, ema200: 95, spreadPct: 0.01, maxSpreadPct: 0.08, fundingRate: 0.0001 };
  const state = (patch: Partial<PlanInput>, id: string) => planChecks({ ...p, ...patch }).find((c) => c.id === id)?.state;
  check("a sound plan passes every check", planChecks(p).every((c) => c.state === "OK"), planChecks(p).filter((c) => c.state !== "OK"));
  check("an old price is a fault", state({ live: false }, "data") === "BAD");
  check("a stop on the wrong side has no size", state({ stop: 101 }, "stop") === "BAD" && planOf({ ...p, stop: 101 }) === null && state({ direction: "SHORT" }, "stop") === "BAD");
  check("a target on the wrong side is a fault", state({ target: 99 }, "reward") === "BAD");
  check("a stop inside the usual movement is a warning", state({ stop: 99.5 }, "stop") === "WARN");
  check("too much risk is a fault", state({ riskPct: 1.5 }, "risk") === "WARN" && state({ riskPct: 5 }, "risk") === "BAD" && state({ openRiskUsdt: 80 }, "total") === "BAD");
  check("against EMA200 is a warning", state({ ema200: 105 }, "trend") === "WARN");
  check("a wide spread or dear funding is a warning", state({ spreadPct: 0.2 }, "cost") === "WARN" && state({ fundingRate: 0.001 }, "cost") === "WARN" && state({ fundingRate: -0.001 }, "cost") === "OK");
  check("nothing is judged before it is filled in", ["stop", "reward", "total", "leverage", "trend"].every((id) => state({ direction: null, stop: 0, target: 0 }, id) === "WAIT") && state({ equity: NaN }, "risk") === "WAIT");
  check("leverage leaves room before forced closing", maxLeverage(100, 98) === 25 && maxLeverage(100, 50) === 1 && state({ riskPct: 60 }, "leverage") === "BAD");
}

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
