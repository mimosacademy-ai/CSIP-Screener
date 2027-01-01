/** The agent panel, risk, debate, scoring, versions and access rules. Pure: no database, no network. Run: npm run test:agents */
import "./env.mts";
import { DEFAULT_SETTINGS, PRESETS, ratingForScore, type AppSettings } from "../src/lib/config";
import { AssessmentAnswer, CLAUDE_MODEL, estimateCost, groundEvidence, inventedNumbers } from "../src/lib/agents/claude";
import { decideRisk, type AccountState } from "../src/lib/agents/risk";
import { at, viewFor } from "../src/lib/agents/roles";
import { assessByRules } from "../src/lib/agents/rules";
import { debate, decide, disagreement, moreCautious, speakByRules } from "../src/lib/agents/strategist";
import { AGENTS, ANALYSTS, type Assessment, type FrameView, type Snapshot, type Stance } from "../src/lib/agents/types";
import { dataProblems } from "../src/lib/engine/candidates";
import { countGaps, quality } from "../src/lib/engine/candles";
import { canMove, LIFECYCLE, statesOf, TERMINAL, validityOf } from "../src/lib/engine/lifecycle";
import type { MtfResult } from "../src/lib/engine/mtf";
import { paperResult } from "../src/lib/engine/paper";
import { makeLiveCostQuote } from "../src/lib/engine/liveCosting";
import { applyPresetToSettings } from "../src/lib/engine/presets";
import type { ReplayTrade } from "../src/lib/engine/replay";
import { newTrade, roundTripCostPct, stepTrade } from "../src/lib/engine/trade";
import { chanceLower, patternStats, patternsOf, suggest, type ReviewedTrade } from "../src/lib/learning/patterns";
import { answersOf, tenQuestions, evaluateOutcome, kindOf } from "../src/lib/learning/review";
import { judgeHistory } from "../src/lib/learning/validate";
import { FORWARD_GATE_DAYS, FORWARD_GATE_TRADES, forwardGateChecks, forwardGateProblem, type ForwardGateEvidence } from "../src/lib/learning/forwardGate";
import { checkParams, moveProblem, STAGES, withVersion } from "../src/lib/learning/versions";
import type { Candle } from "../src/lib/providers/types";
import { mcpProblem } from "../src/app/api/mcp/route";
import { MCP_TOOLS } from "../src/lib/ai/mcp";
import { foreignOrigin } from "../src/proxy";

let passed = 0;
let failed = 0;
function check(name: string, ok: boolean, detail: unknown = "") {
  if (ok) passed++;
  else failed++;
  console.log(`${ok ? "  ok  " : " FAIL "} ${name}${ok || detail === "" ? "" : ` -> ${JSON.stringify(detail)}`}`);
}
const near = (a: number, b: number, eps = 1e-9) => Math.abs(a - b) < eps;
const s: AppSettings = applyPresetToSettings(PRESETS.scalper, DEFAULT_SETTINGS);
const M15 = 900_000;
const NOW = 1_800_000_000_000;

/* ---------- a made-up snapshot, only for these tests ---------- */
const frame = (k: number): FrameView => ({
  closeMs: NOW - 1, close: 100, emaSide: k, regime: k > 0 ? "TRENDING_UP" : "TRENDING_DOWN",
  features: { ema20: 100 - k, ema50: 100 - 2 * k, ema200: 100 - 4 * k, emaStack: k, slopeAtr: k, rsi: 50 + 8 * k, bbPos: 0.6, bbWidthPct: 3, relVolume: 1.4, volumeBalance: 0.4 * k, atrRank: 0.5, swing: k > 0 ? "HH_HL" : "LH_LL", rangePos: k > 0 ? 0.4 : 0.6, stretchAtr: 0.5 * k },
  structure: k, lastBreak: k > 0 ? "BULL BOS" : "BEAR BOS", swingHigh: 104, swingLow: 97, bullOrderBlock: { top: 99, bottom: 98 }, bearOrderBlock: null, bullGap: null, bearGap: null,
  waveTrend: 5 * k, moneyFlow: 3 * k, divergence: null, macdHistogram: 0.2 * k, asiAboveAverage: 10 * k,
});
const snapshot = (k: 1 | -1 = 1, patch: Partial<Snapshot> = {}): Snapshot => ({
  id: "t", takenAtMs: NOW, exchange: "TEST", instrument: "USDT_PERPETUAL", symbol: "TESTUSDT", tf: "15m", direction: k > 0 ? "LONG" : "SHORT", strategyVersion: "test", candleCloseMs: NOW - 1,
  price: { last: 100, exchange: "TEST", ageMs: 100 },
  setup: { score: 86, rating: "A", parts: [], missing: [], gates: [{ name: "Data", pass: true, reason: "" }], failing: [], smcAge: 1, changeOfCharacter: false, fairValueGap: true, entry: 100, zoneLow: 99.9, zoneHigh: 100.1, stop: 100 - k, invalidation: 100 - 0.8 * k, tp1: 100 + k, tp2: 100 + 2 * k, tp3: 100 + 3 * k, netRr: 2.2, stopAtr: 1.6, atrPct: 0.6 },
  frames: { "15m": frame(k), "1h": frame(k), "4h": frame(k), "1d": frame(k) },
  market: { btc: { regime4h: k > 0 ? "TRENDING_UP" : "TRENDING_DOWN", regime1h: k > 0 ? "TRENDING_UP" : "TRENDING_DOWN", side4h: k, side1h: k, atrRank1h: 0.5 }, eth: null },
  flow: { exchange: "TEST", instrument: "USDT_PERPETUAL", symbol: "TESTUSDT", bid: 99.99, ask: 100.01, spreadPct: 0.02, imbalance: 0.2 * k, depthUsd: 500_000, fundingRate: 0.0001, openInterestUsd: 1e8, turnover24h: 1e9, exchangeTimeMs: NOW, receivedAtMs: NOW } as Snapshot["flow"],
  problems: [], ...patch,
});
const account: AccountState = { equity: 10_000, dayStartEquity: 10_000, dayPnl: 0, open: [] };
const panel = (snap: Snapshot) => ANALYSTS.map((a) => assessByRules(a, snap, s));

console.log("Candles and stale data");
{
  const bar = (i: number): Candle => ({ openTimeMs: i * M15, closeTimeMs: (i + 1) * M15 - 1, open: 1, high: 1, low: 1, close: 1, volume: 1, turnover: 1 });
  const bars = [0, 1, 2, 3].map(bar);
  check("a series that ends on the newest closed candle is current", !quality(bars, "15m", 4 * M15 + 5_000).stale);
  check("one candle later it is stale", quality(bars, "15m", 5 * M15 + 5_000).stale);
  check("a hole is counted", countGaps([bar(0), bar(1), bar(4)], "15m") === 2);
  const rows = (["15m", "1h", "4h", "1d"] as const).map((tf) => ({ tf, stale: false, gaps: 0 }));
  const mtf = (patch: object = {}) => ({ provider: "TEST", rows: rows.map((r) => (r.tf === "1h" ? { ...r, ...patch } : r)) }) as unknown as MtfResult;
  const flow = snapshot().flow;
  check("good data has no problems", dataProblems("15m", mtf(), flow, "TEST", NOW).length === 0);
  check("a stale frame is a problem", dataProblems("15m", mtf({ stale: true }), flow, "TEST", NOW).length === 1);
  check("a gap is a problem", dataProblems("15m", mtf({ gaps: 2 }), flow, "TEST", NOW).length === 1);
  check("an old order book is a problem", dataProblems("15m", mtf(), flow, "TEST", NOW + 31_000).length === 1);
  check("an order book of another exchange is a problem", dataProblems("15m", mtf(), flow, "OTHER", NOW).length >= 1);
  check("no order book is a problem", dataProblems("15m", mtf(), null, "TEST", NOW).length === 1);
}

console.log("Analysts");
for (const k of [1, -1] as const) {
  const snap = snapshot(k);
  const side: Stance = k > 0 ? "LONG" : "SHORT";
  for (const a of panel(snap)) {
    check(`${a.agent} supports a clean ${side.toLowerCase()}`, a.stance === side && a.confidence > 60 && a.confidence <= 100, a);
    check(`${a.agent}: every piece of evidence is the real value`, a.evidence.length >= 2 && a.evidence.every((e) => Object.is(at(viewFor(a.agent, snap), e.field), e.value)));
  }
  check(`the same snapshot gives the same ${side.toLowerCase()} answers`, JSON.stringify(panel(snap)) === JSON.stringify(panel(snapshot(k))));
}
{
  const snap = snapshot();
  const view = JSON.stringify(viewFor("ORDER_FLOW", snap));
  check("the order flow agent cannot see the levels or the other agents' data", !view.includes("rsi") && !view.includes("tp1") && view.includes("spreadPct"));
  check("every agent has a view", AGENTS.every((a) => Object.keys(viewFor(a, snap)).length > 0));
  const empty = snapshot(1, { frames: {}, market: { btc: null, eth: null }, flow: null });
  check("without data no analyst takes a side", panel(empty).every((a) => a.stance === "NEUTRAL" || a.stance === "REJECT"), panel(empty).map((a) => a.stance));
  const mixed = snapshot(1, { frames: { "15m": frame(1), "1h": frame(1), "4h": frame(-1), "1d": frame(-1) } });
  const tfs = assessByRules("TIMEFRAMES", mixed, s);
  check("timeframe conflicts are named and counted", tfs.stance === "SHORT" && (tfs.output.conflicts as string[]).join() === "1D,H4" && tfs.output.countertrend === true && tfs.output.alignment === 30, tfs);
}

console.log("Checks on Claude's answers");
{
  const view = viewFor("TECHNICAL", snapshot());
  const ok = { stance: "LONG", confidence: 70, summary: "x", evidence: [{ field: "frames.15m.features.rsi", meaning: "m", supports: "LONG" }], concerns: [], wouldChange: [] };
  check("a complete answer is accepted", AssessmentAnswer.safeParse(ok).success);
  check("an unknown stance is refused", !AssessmentAnswer.safeParse({ ...ok, stance: "BUY" }).success);
  check("a missing field is refused", !AssessmentAnswer.safeParse({ stance: "LONG" }).success);
  const cite = (field: string) => groundEvidence([{ field, meaning: "m", supports: "LONG" }], view);
  check("a cited field gets the server's value", cite("frames.15m.features.rsi")?.[0].value === 58);
  check("a field that does not exist is refused", cite("frames.15m.features.vwap") === null);
  check("a field outside the agent's access is refused", cite("flow.imbalance") === null);
  check("inherited names are not fields", cite("constructor") === null);
  check("numbers from the data pass", inventedNumbers(["RSI is 58 and price trades at 100"], view).length === 0);
  check("a made-up number is caught", inventedNumbers(["Support sits at 97.35"], view).join() === "97.35");
  check("cost is estimated from the tokens", near(estimateCost(CLAUDE_MODEL, { input_tokens: 1_000_000, output_tokens: 100_000 }), 6));
  check("an unknown model is not billed as free", estimateCost("something-else", { input_tokens: 1_000_000, output_tokens: 0 }) >= 10);
}

console.log("Risk veto");
{
  const good = decideRisk(snapshot(), account, s);
  check("a sound setup is allowed", good.allowed, good.checks.filter((c) => !c.pass));
  const worst = 100.1;
  const loss = good.size!.quantity * ((worst - 99) + (worst * roundTripCostPct(s)) / 100);
  check("a full loss at the worst fill is at most 0.5% of equity", loss <= 50 + 1e-6 && loss > 45, loss);
  const veto = (name: string, snap: Snapshot, acc = account, cfg = s) => {
    const r = decideRisk(snap, acc, cfg);
    check(`veto: ${name}`, !r.allowed && r.checks.some((c) => !c.pass && c.name === name), r.checks.filter((c) => !c.pass));
    const final = decide(snap, panel(snapshot()), r, cfg);
    check(`veto: ${name}, and five agreeing analysts cannot lift it`, final.decision === "REJECTED", final);
  };
  const setup = (p: Partial<Snapshot["setup"]>) => snapshot(1, { setup: { ...snapshot().setup, ...p } });
  veto("Planned reward to risk", setup({ netRr: 1.49 }));
  veto("Planned reward to risk", setup({ netRr: 1.49 }), account, { ...s, minRiskReward: 1 });
  veto("Stop, entry and targets are in order", setup({ stop: 101 }));
  veto("Stop distance", setup({ stopAtr: 9 }));
  veto("Volatility", setup({ atrPct: 50 }));
  veto("Data is fresh and complete", snapshot(1, { problems: ["The newest 1H candle is missing"] }));
  veto("Spread", snapshot(1, { flow: { ...snapshot().flow!, spreadPct: 0.5 } }));
  veto("Depth", snapshot(1, { flow: { ...snapshot().flow!, depthUsd: 10 } }));
  veto("Setup still valid at the live price", snapshot(1, { price: { last: 98, exchange: "TEST", ageMs: 1 } }));
  const pos = (symbol: string, direction = "SHORT") => ({ symbol, tf: "15m", direction, riskPct: 0.5 });
  /** The paper account's limits stop its own position. The signal is still shown, because they say nothing about the setup. */
  const full = (name: string, acc: typeof account) => {
    const r = decideRisk(snapshot(), acc, s);
    const final = decide(snapshot(), panel(snapshot()), r, s);
    check(`${name}: the paper account does not trade it`, !r.allowed && r.overLimit && r.checks.some((c) => !c.pass && c.name === name), r.checks.filter((c) => !c.pass));
    check(`${name}: a setup the panel approves is still shown, with the reason`, final.decision === "APPROVED" && final.reasons.some((x) => /paper account's limits/.test(x)), final);
    const poor = setup({ netRr: 1.2 });
    const weak = decideRisk(poor, acc, s);
    check(`${name}: together with a fault of the setup it is refused`, !weak.overLimit && decide(poor, panel(snapshot()), weak, s).decision === "REJECTED", weak.checks.filter((c) => !c.pass));
  };
  full("Daily loss limit", { ...account, dayPnl: -200 });
  full("Positions at once", { ...account, open: ["A", "B", "C", "D"].map((x) => pos(x)) });
  full("Total risk", { ...account, open: [{ ...pos("A"), riskPct: 1.8 }] });
  veto("One position per pair", snapshot(), { ...account, open: [pos("TESTUSDT")] });
  check("a setting cannot raise the risk above 0.5%", decideRisk(snapshot(), account, { ...s, risk: { ...s.risk, riskPerTradePct: 5 } }).riskPct === 0.5);
}

console.log("Debate and decision");
{
  const mk = (agent: Assessment["agent"], stance: Stance, confidence: number): Assessment => ({ agent, stance, confidence, summary: agent, evidence: [{ field: "x", value: 1, meaning: "m", supports: stance }], concerns: [], wouldChange: [], output: {} });
  const agree = ANALYSTS.map((a) => mk(a, "LONG", 80));
  const opts = { maxRounds: 2, deadlineMs: Date.now() + 1e6, speak: async (a: Assessment, b: Assessment, r: number) => speakByRules(a, b, r) };
  check("no debate without disagreement", (await debate(agree, "LONG", opts)).debate === null);
  const weak = agree.map((a, i) => (i === 0 ? mk(a.agent, "SHORT", 40) : a));
  check("a weak objection does not start one", disagreement(weak, "LONG") === null);
  const clash = agree.map((a, i) => (i === 0 ? mk(a.agent, "SHORT", 90) : a));
  let turns = 0;
  const stubborn = { ...opts, speak: async (a: Assessment, b: Assessment, r: number) => (turns++, { ...speakByRules(a, b, r), position: a.stance, confidence: a.confidence - 1, changedFrom: null }) };
  const long = await debate(clash, "LONG", stubborn);
  check("a debate stops at the round limit", long.debate?.endedBy === "ROUND_LIMIT" && long.debate.rounds === 2 && turns === 4, long.debate?.endedBy);
  const same = await debate(clash, "LONG", { ...opts, maxRounds: 50, speak: async (a, b, r) => ({ ...speakByRules(a, b, r), position: a.stance, confidence: a.confidence }) });
  check("a debate stops when nobody moves", same.debate?.endedBy === "NO_CHANGE" && same.debate.rounds === 1);
  check("a debate stops at its deadline", (await debate(clash, "LONG", { ...opts, deadlineMs: 0 })).debate?.endedBy === "TIMEOUT");
  const settled = await debate(clash, "LONG", { ...opts, speak: async (a, b, r) => ({ ...speakByRules(a, b, r), ...(a.stance === "SHORT" ? { position: "NEUTRAL" as const, changedFrom: "SHORT" as const } : {}) }) });
  check("a debate ends when it is resolved", settled.debate?.endedBy === "RESOLVED" && disagreement(settled.list, "LONG") === null);

  const ok = decideRisk(snapshot(), account, s);
  const verdict = (list: Assessment[], snap = snapshot(), r = ok) => decide(snap, list, r, s).decision;
  check("agreement on a complete setup is approved", verdict(agree) === "APPROVED");
  check("one firm objection means waiting", verdict(clash) === "WAIT_FOR_CONFIRMATION");
  check("two mean the watchlist", verdict(clash.map((a, i) => (i === 1 ? mk(a.agent, "SHORT", 70) : a))) === "WATCHLIST");
  check("a rejection for execution means the watchlist", verdict(agree.map((a, i) => (i === 3 ? mk(a.agent, "REJECT", 90) : a))) === "WATCHLIST");
  const regimeSnapshot = (regime: string, atrRank: number | null) => snapshot(1, {
    frames: { ...snapshot().frames, "1h": { ...frame(1), regime, features: { ...frame(1).features, atrRank } } },
  });
  for (const [label, snap] of [
    ["high volatility anomaly", regimeSnapshot("HIGH_VOLATILITY_ANOMALY", 0.97)],
    ["unavailable market regime", regimeSnapshot("UNKNOWN", null)],
  ] as const) {
    const assessments = ANALYSTS.map((a) => a === "MARKET" ? assessByRules(a, snap, s) : mk(a, "LONG", 100));
    const market = assessments.find((a) => a.agent === "MARKET");
    check(`a fixed ${label} veto cannot be overruled by agreeing analysts`, market?.stance === "REJECT" && decide(snap, assessments, decideRisk(snap, account, s), s).decision === "WATCHLIST", market);
  }
  check("no support is not an approval", verdict(ANALYSTS.map((a) => mk(a, "NEUTRAL", 40))) === "WAIT_FOR_CONFIRMATION");
  const fail = (score: number, n: number) => snapshot(1, { setup: { ...snapshot().setup, score, gates: Array.from({ length: n }, (_, i) => ({ name: `G${i}`, pass: false, reason: "no" })) } });
  check("a missing condition is never approved", verdict(agree, fail(95, 1)) === "WAIT_FOR_CONFIRMATION" && verdict(agree, fail(65, 3)) === "WATCHLIST" && verdict(agree, fail(40, 3)) === "REJECTED");
  check("Claude can lower a decision but not raise it", moreCautious("APPROVED", "WATCHLIST") === "WATCHLIST" && moreCautious("WATCHLIST", "APPROVED") === "WATCHLIST" && moreCautious("REJECTED", "APPROVED") === "REJECTED");
}

console.log("States");
{
  check("closed, missed and terminal entry outcomes are final", TERMINAL.join() === "CLOSED,MISSED,EXPIRED,INVALIDATED,CANCELLED");
  check("nothing starts in the middle", LIFECYCLE.every((x) => canMove(null, x) === (x === "CANDIDATE")));
  check("only an approved setup can wait for its entry", LIFECYCLE.filter((x) => canMove(x, "WAITING_ENTRY")).join() === "APPROVED,DATA_UNAVAILABLE");
  check("a rejected setup cannot become active", !canMove("REJECTED", "ACTIVE") && !canMove("REJECTED", "APPROVED") && !canMove("CLOSED", "ACTIVE"));
  const plan = { direction: "LONG" as const, entry: 100, zoneLow: 99.9, zoneHigh: 100.1, stop: 99, tp: [101, 102, 103] as [number, number, number], confirmedMs: 0, entryExpiresMs: 3 * M15, maxHoldMs: 100 * M15 };
  const bar = (i: number, open: number, high: number, low: number, close: number) => ({ openMs: i * M15, closeMs: (i + 1) * M15 - 1, open, high, low, close });
  const run = (...bars: ReturnType<typeof bar>[]) => bars.reduce((st, b) => stepTrade(plan, st, b, 0.1), newTrade());
  const away = bar(0, 100.5, 100.6, 100.4, 100.5);
  check("a setup without a fill expires", statesOf(newTrade(), run(away, { ...away, ...{ openMs: 4 * M15, closeMs: 5 * M15 } })).join() === "EXPIRED");
  const inval = run(bar(0, 98.5, 98.6, 98.4, 98.5));
  check("the stop level before the entry invalidates it", statesOf(newTrade(), inval).join() === "INVALIDATED" && inval.r === null, inval);
  const both = run(bar(0, 100, 100.05, 99.95, 100), bar(1, 100, 101.5, 98.5, 100));
  check("a candle with both the stop and a target counts as the stop", both.status === "STOP_LOSS_HIT" && both.ambiguous && (both.r as number) < -1, both);
  check("a gap can fill and close at once", statesOf(newTrade(), both).join() === "ACTIVE,IN_POSITION,CLOSED");
  const live = { fresh: true, inZone: true };
  check("the validity labels follow the price", validityOf("WAITING_FOR_ENTRY", live) === "VALID TO ENTER" && validityOf("WAITING_FOR_ENTRY", { ...live, inZone: false }) === "WAITING FOR ENTRY" && validityOf("MISSED_ENTRY", live) === "ENTRY MISSED" && validityOf("TP1_HIT", live) === "ACTIVE" && validityOf("CLOSED_BE", live) === "CLOSED");
  check("an old price is never valid to enter", validityOf("VALID_ENTRY", { fresh: false, inZone: true }) === "NO LIVE DATA");
}

console.log("Paper results");
{
  const p = paperResult(100, 99, 40, 1.5, s);
  check("net is the result in R times the risk", near(p.net, 60), p);
  check("gross less every cost is net", near(p.gross - p.fees - p.slippage - p.funding, p.net), p);
  check("the costs match the model", near(p.fees, (4000 * 2 * s.feeRatePct) / 100) && near(p.slippage, (4000 * 2 * s.slippagePct) / 100));
  const liveQuote = makeLiveCostQuote(s, { exchange: "OKX", atrPct: 1, spreadPct: 0.2 });
  const withQuote = paperResult(100, 99, 40, 1.5, s, liveQuote);
  check("paper results retain every publication quote component", near(withQuote.fees, (4000 * liveQuote.feePct) / 100) && near(withQuote.slippage, (4000 * liveQuote.slippagePct) / 100) && near(withQuote.funding, (4000 * liveQuote.fundingPct) / 100) && near(withQuote.gross - withQuote.fees - withQuote.slippage - withQuote.funding, withQuote.net), withQuote);
}

console.log("Reviews");
{
  check("kinds are told apart", kindOf("STOP_LOSS_HIT", true) === "EXECUTED" && kindOf("MISSED_ENTRY", false) === "UNFILLED" && kindOf("EXPIRED", false) === "EXPIRED" && kindOf("INVALIDATED", false) === "INVALIDATED" && kindOf("CANCELLED", false) === "CANCELLED");
  const paper = { status: "NOT_FILLED", fillPrice: null, netPnl: null, realizedR: null, plannedRr: 2 } as unknown as Parameters<typeof evaluateOutcome>[1];
  const none = evaluateOutcome("EXPIRED", paper, null, null);
  check("a signal that never traded has no result", none.netPnl === null && none.realizedR === null && none.minutes === null);
  const done = { status: "CLOSED", fillPrice: 100.05, plannedEntry: 100, direction: "LONG", netPnl: -55, realizedR: -1.1, mfeR: 0.2, maeR: -1, fees: 1, slippage: 1, funding: 1, createdAt: new Date(-600_000), openedAt: new Date(0), closedAt: new Date(3_600_000), plannedRr: 2, ambiguous: false } as unknown as Parameters<typeof evaluateOutcome>[1];
  const ev = evaluateOutcome("STOP_LOSS_HIT", done, "TRENDING_UP", "RANGING");
  check("a trade is measured", ev.minutes === 60 && ev.costs === 3 && near(ev.entrySlipPct as number, 0.05, 1e-6) && near(ev.entryQuality as number, 0.2 / 1.2));
  const snap = snapshot();
  const patterns = patternsOf(snap, { filled: true, status: "STOP_LOSS_HIT", r: -1.1, mfe: 0.2, mae: 1 });
  check("patterns are found", patterns.includes("NO_FOLLOW_THROUGH") && !patterns.includes("LOW_SCORE"), patterns);
  const answers = answersOf(panel(snap), snap, ev, patterns);
  check("each analyst answers all eight questions", answers.length === 5 && answers.every((a) => a.worked && a.failed && a.usefulEvidence && a.misleadingEvidence.length > 0 && a.regimeChanged.startsWith("Yes") && a.entryTiming && a.stopPlacement && a.betterFilter), answers[0]);
  check("the wait for the entry is measured", ev.minutesToEntry === 10, ev.minutesToEntry);
  const ten = tenQuestions(panel(snap), snap, ev, patterns, { trades: 3, averageR: 0.4 });
  check("ten questions, each with an answer", ten.length === 10 && ten.every((q) => q.question.endsWith("?") && q.answer.length > 2 && !/undefined|NaN|null/.test(q.answer)), ten);
  check("three earlier trades are too few to compare with", /too few/.test(ten[8].answer), ten[8]);
  const list = (n: number, bad: number): ReviewedTrade[] => Array.from({ length: n }, (_, i) => ({ filled: true, r: i < bad ? -1 : 1, patterns: i < bad ? ["LOW_SCORE"] : [] }));
  check("a single losing trade proposes nothing", suggest(list(1, 1), s, 20, () => false) === null);
  check("nineteen trades are too few", suggest(list(19, 10), s, 20, () => false) === null);
  const idea = suggest(list(40, 20), s, 20, () => false);
  check("a clear pattern in forty trades proposes one change", idea?.pattern === "LOW_SCORE" && Object.keys(idea.params).join() === "minScore" && (idea.params.minScore as number) > s.minScore, idea);
  check("what was tried is not proposed again", suggest(list(40, 20), s, 20, () => true) === null);
  check("small groups give no verdict", chanceLower([1, -1], [1, 1, 1, 1, 1]) === null && patternStats(list(30, 3))[0].worse === null);
}

console.log("Strategy versions");
{
  check("only listed parameters can change", checkParams({ feeRatePct: 0 }).error !== null && checkParams({ __proto__: 1, minScore: 80 }).params.minScore === 80 && checkParams({ constructor: 1 }).error !== null);
  check("limits hold", checkParams({ minRiskReward: 1 }).error !== null && checkParams({ minScore: "80" }).error !== null);
  const before = JSON.stringify(s);
  const v = withVersion(s, "v6.9", { minScore: 85, smcWindowBars: 1 });
  check("a version does not touch the settings it starts from", JSON.stringify(s) === before && v.minScore === 85 && v.confluence.smcWindowBars === 1 && v.strategyVersion === "v6.9");
  check("the system cannot approve or activate", (["APPROVED", "ACTIVE"] as const).every((to) => STAGES.every((from) => moveProblem(from, to, "SYSTEM") !== null)));
  check("stages cannot be skipped", moveProblem("PROPOSED", "APPROVED", "USER") !== null && moveProblem("BACKTESTED", "ACTIVE", "USER") !== null && moveProblem("REJECTED", "ACTIVE", "USER") !== null);
  check("the operator can approve, activate and roll back", moveProblem("PAPER_VALIDATED", "APPROVED", "USER") === null && moveProblem("APPROVED", "ACTIVE", "USER") === null && moveProblem("RETIRED", "ACTIVE", "USER") === null);

  const DAY = 86_400_000;
  const made = (n: number, r: (i: number) => number): ReplayTrade[] => Array.from({ length: n }, (_, i) => ({ symbol: "T", direction: "LONG", signalMs: (i * 90 * DAY) / n, entryMs: (i * 90 * DAY) / n, exitMs: (i * 90 * DAY) / n + 1, r: r(i) }) as unknown as ReplayTrade);
  const base = made(200, (i) => (i % 2 ? 0.8 : -1));
  const better = made(200, (i) => (i % 2 ? 1.8 : -1));
  const judge = (candidate: ReplayTrade[], neighbour = candidate, stressed = candidate) => judgeHistory({ baseline: base, candidate, neighbours: [{ label: "n", trades: neighbour }], stressed }, 0, 90 * DAY, 30);
  const failedOf = (r: ReturnType<typeof judge>) => r.checks.filter((c) => !c.pass).map((c) => c.name);
  check("a clearly better version passes", failedOf(judge(better)).length === 0, failedOf(judge(better)));
  check("the same version does not", failedOf(judge(base)).includes("Out of sample"));
  const overfit = made(200, (i) => (i < 140 ? (i % 2 ? 3 : -0.5) : i % 2 ? 0.5 : -1));
  check("one that only fits the past fails out of sample", failedOf(judge(overfit)).includes("Out of sample"));
  check("one that needs its exact value fails", failedOf(judge(better, base)).includes("Neighbouring values"));
  check("one that needs low costs fails", failedOf(judge(better, better, base)).includes("Costs 50% higher"));
  check("few unseen trades are not enough", failedOf(judge(better.slice(0, 145))).includes("Enough unseen trades"));
  const evidence = (days = FORWARD_GATE_DAYS, trades = FORWARD_GATE_TRADES, candidateR = 0.5, baselineR = 0): ForwardGateEvidence => ({
    versionId: "v7.1", baselineId: "v7", sinceMs: Date.now() - days * DAY, elapsedDays: days,
    candidate: Array.from({ length: trades }, (_, i) => ({ signalMs: i + 1, exitMs: i + 2, r: candidateR, costComplete: true })),
    baseline: Array.from({ length: trades }, (_, i) => ({ signalMs: i + 1, exitMs: i + 2, r: baselineR, costComplete: true })),
  });
  check("the locked forward gate needs 60 days and 100 complete paper trades", forwardGateProblem(evidence()) === null && forwardGateProblem(evidence(FORWARD_GATE_DAYS - 1))?.includes("Forward paper window") === true && forwardGateProblem(evidence(FORWARD_GATE_DAYS, FORWARD_GATE_TRADES - 1))?.includes("Closed post-proposal paper trades") === true);
  check("missing paper costs cannot qualify", forwardGateChecks({ ...evidence(), candidate: [{ signalMs: 1, exitMs: 2, r: 1, costComplete: false }] }).find((c) => c.name === "Paper cost provenance")?.pass === false);
  check("a positive paper result must also beat its baseline", forwardGateProblem({ ...evidence(), baseline: evidence().candidate.map((t) => ({ ...t, r: 1 })) })?.includes("Paper result") === true);
  check("every forward check is reported", forwardGateChecks(evidence()).every((c) => c.pass) && forwardGateChecks(evidence(0, 0)).some((c) => !c.pass));
}

console.log("Scores and access");
{
  check("score bands", ratingForScore(90) === "A+" && ratingForScore(89) === "A" && ratingForScore(79) === "B" && ratingForScore(69) === "NONE");
  check("the MCP token is required", mcpProblem(null, "secret", true)?.status === 401 && mcpProblem("Bearer wrong", "secret", true)?.status === 401 && mcpProblem("Basic secret", "secret", true)?.status === 401);
  check("the right token works", mcpProblem("Bearer secret", "secret", true) === null);
  check("without a token MCP is off in production", mcpProblem(null, undefined, true)?.status === 503 && mcpProblem(null, "", true)?.status === 503);
  check("every tool only reads", MCP_TOOLS.every((t) => t.name.startsWith("get_") && t.readOnlyHint));
  const h = (o: Record<string, string>) => new Headers(o);
  check("changes from another site are refused", foreignOrigin(h({ origin: "https://evil.example", host: "app.example" })) && !foreignOrigin(h({ origin: "https://app.example", host: "app.example" })) && !foreignOrigin(h({ host: "app.example" })) && foreignOrigin(h({ origin: "null", host: "app.example" })));
}

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
