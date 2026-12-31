/** From a setup the screen found to a decided one: snapshot, panel, and the record of both. */
import { randomUUID } from "node:crypto";
import { and, eq, inArray, lt, sql } from "drizzle-orm";
import { evaluateCandidate as runAndStore } from "@/lib/agents/panel";
import type { FrameView, MarketView, Snapshot } from "@/lib/agents/types";
import { db } from "@/db";
import { marketSnapshots, signalCandidates } from "@/db/schema";
import { type AppSettings, type Timeframe, TF_LABEL, TF_MS } from "@/lib/config";
import { log } from "@/lib/health";
import { emit } from "@/lib/intel/orchestrator";
import type { MarketFlow } from "@/lib/providers/flow";
import { HTF_CONTEXT } from "./confluence";
import { advance } from "./lifecycle";
import type { FrameAnalysis, MtfResult } from "./mtf";
import { accountState } from "./paper";
import type { CandidateEvaluation } from "./signal";
import type { BtcCorrelationGuard } from "./btc";
import { makeLiveCostQuote } from "./liveCosting";

/** An order book or price older than this cannot support an approval. */
const MAX_QUOTE_AGE_MS = 30_000;
const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : null);
const zone = (z: { top: number; bottom: number } | null) => (z ? { top: z.top, bottom: z.bottom } : null);

function frameView(a: FrameAnalysis): FrameView {
  const { LONG } = a.legs;
  return {
    closeMs: a.closeTimeMs, close: a.close, emaSide: a.emaSide, regime: a.regime, features: LONG.features, structure: a.smc.marketTrend,
    lastBreak: a.smc.lastStructure ? `${a.smc.lastStructure.side} ${a.smc.lastStructure.kind}` : null,
    swingHigh: num(a.smc.lastSwingHigh), swingLow: num(a.smc.lastSwingLow),
    bullOrderBlock: zone(a.smc.bullOrderBlock), bearOrderBlock: zone(a.smc.bearOrderBlock), bullGap: zone(a.smc.bullFVG), bearGap: zone(a.smc.bearFVG),
    waveTrend: LONG.vmc.wt1 - LONG.vmc.wt2, moneyFlow: num(a.vuManChu.rsiMFI) ?? 0,
    divergence: a.vuManChu.bullishDivergence ? "BULLISH" : a.vuManChu.bearishDivergence ? "BEARISH" : null,
    macdHistogram: num(a.macd.histogram) ?? 0, asiAboveAverage: LONG.asi.value - LONG.asi.average,
  };
}

export function marketView(mtf: MtfResult | null): MarketView {
  const [h4, h1] = [mtf?.analyses["4h"], mtf?.analyses["1h"]];
  if (!h4 || !h1) return null;
  return { regime4h: h4.regime, regime1h: h1.regime, side4h: h4.emaSide, side1h: h1.emaSide, atrRank1h: h1.legs.LONG.features.atrRank };
}

/** Everything that makes the data unfit for a signal. An empty list means it can be used. */
export function dataProblems(tf: Timeframe, mtf: MtfResult, flow: MarketFlow | null, exchange: string, now = Date.now()): string[] {
  const out: string[] = [];
  for (const f of [tf, ...HTF_CONTEXT[tf]]) {
    const row = mtf.rows.find((r) => r.tf === f);
    if (!row) out.push(`${TF_LABEL[f]} candles are not available`);
    else if (row.stale) out.push(`The newest ${TF_LABEL[f]} candle is missing`);
    else if (row.gaps) out.push(`${row.gaps} ${TF_LABEL[f]} candle${row.gaps > 1 ? "s are" : " is"} missing`);
  }
  if (mtf.provider && mtf.provider !== exchange) out.push(`Candles come from ${mtf.provider}, not ${exchange}`);
  if (!flow || flow.bid === null) out.push("There is no order book");
  else {
    if (flow.exchange !== exchange) out.push(`The order book comes from ${flow.exchange}, not ${exchange}`);
    if (now - (flow.exchangeTimeMs ?? flow.receivedAtMs) > MAX_QUOTE_AGE_MS || now - flow.receivedAtMs > MAX_QUOTE_AGE_MS) out.push("The order book is out of date");
  }
  return out;
}

function basisOf(a: { settings: AppSettings; mtf: MtfResult; tf: Timeframe; exchange: string; rec: CandidateEvaluation; flow: MarketFlow | null }): Snapshot["basis"] {
  const { settings: s, mtf, tf, exchange, rec, flow } = a;
  const { smc, vuManChu, macd, asi, emaPeriod, atrPeriod, confluence, scoreWeights, minScore, minRiskReward, tpR, trailAtr, maxHoldBars, entryExpiryCandles, entryToleranceAtr, slAtrBuffer, feeRatePct, slippagePct, fundingReservePct } = s;
  let quote: ReturnType<typeof makeLiveCostQuote> | undefined;
  let error: string | undefined;
  try {
    quote = makeLiveCostQuote(s, { exchange, atrPct: rec.atrPct, spreadPct: flow?.spreadPct });
  } catch (err) {
    error = (err as Error).message;
  }
  return {
    parameters: { smc, vuManChu, macd, asi, emaPeriod, atrPeriod, confluence, scoreWeights, minScore, minRiskReward },
    exits: { tpR, trailAtr, maxHoldBars, entryExpiryCandles, entryToleranceAtr, slAtrBuffer },
    costs: { feeRatePct, slippagePct, fundingReservePct, execution: s.execution, ...(quote ? { quote } : {}), ...(error ? { error } : {}) },
    sources: Object.fromEntries(Object.keys(mtf.analyses).map((f) => [f, mtf.provider])),
    regime: mtf.analyses[tf].intel,
  };
}

export function buildSnapshot(a: {
  symbol: string; exchange: string; tf: Timeframe; rec: CandidateEvaluation; mtf: MtfResult; flow: MarketFlow | null; market: Snapshot["market"]; settings: AppSettings; now?: number; btcGuard?: BtcCorrelationGuard;
}): Snapshot {
  const { rec, mtf, tf, flow } = a;
  const now = a.now ?? Date.now();
  const leg = mtf.analyses[tf].legs[rec.direction];
  const mid = flow && flow.bid !== null && flow.ask !== null ? Number(((flow.bid + flow.ask) / 2).toPrecision(12)) : null;
  const problems = dataProblems(tf, mtf, flow, a.exchange, now);
  if (a.btcGuard && (a.btcGuard.decision === "VETO" || a.btcGuard.decision === "INSUFFICIENT_DATA")) {
    problems.push(`BTC guard: ${a.btcGuard.reason}`);
  }
  return {
    id: randomUUID(), takenAtMs: now, exchange: a.exchange, instrument: "USDT_PERPETUAL", symbol: a.symbol, tf, direction: rec.direction,
    strategyVersion: a.settings.strategyVersion, candleCloseMs: leg.closeTimeMs,
    price: { last: mid, exchange: flow?.exchange ?? null, ageMs: flow ? Math.max(0, now - flow.receivedAtMs) : null },
    setup: {
      score: rec.score, rating: rec.rating, parts: rec.breakdown, missing: rec.missing, gates: rec.gates, failing: rec.gates.filter((g) => !g.pass).map((g) => g.name),
      smcAge: leg.smc.age, changeOfCharacter: leg.smc.choch, fairValueGap: leg.smc.fvg,
      entry: rec.entryPrice, zoneLow: rec.entryZoneLow, zoneHigh: rec.entryZoneHigh, stop: rec.stopLoss, invalidation: rec.invalidationLevel,
      tp1: rec.tp1, tp2: rec.tp2, tp3: rec.tp3, netRr: rec.netRr, stopAtr: rec.stopAtr, atrPct: rec.atrPct,
    },
    frames: Object.fromEntries(Object.entries(mtf.analyses).map(([f, x]) => [f, frameView(x)])),
    basis: basisOf(a),
    market: a.market, flow, problems, btcGuard: a.btcGuard,
  };
}

/** Has the panel already judged this candle, or a later one, for this setup? */
async function alreadyJudged(signalId: string, candleCloseMs: number) {
  const [row] = await db
    .select({ state: signalCandidates.state, judged: marketSnapshots.candleCloseMs })
    .from(signalCandidates)
    .leftJoin(marketSnapshots, eq(marketSnapshots.id, signalCandidates.snapshotId))
    .where(eq(signalCandidates.signalId, signalId));
  return { state: row?.state ?? null, done: (row?.judged ?? 0) >= candleCloseMs };
}

/**
 * Takes one setup through the panel, once per closed candle. Returns true when it is
 * approved and still has to be published.
 */
export async function consider(signalId: string, snap: Snapshot, presetId: string, s: AppSettings, anchorMs: number): Promise<boolean> {
  const { state, done } = await alreadyJudged(signalId, snap.candleCloseMs);
  if (state === "APPROVED") return true;
  if (state !== null && !["CANDIDATE", "EVALUATING", "REJECTED", "DATA_UNAVAILABLE"].includes(state)) return false;
  // Missing data is asked for again on every scan; a judged candle is not.
  if (done && state !== "DATA_UNAVAILABLE") return false;
  const fresh = {
    score: snap.setup.score, rating: snap.setup.rating, gatesPassed: snap.setup.failing.length === 0, regime: snap.frames[snap.tf]?.regime ?? null, strategyVersion: snap.strategyVersion, presetId,
    // The SMC signal is usable for this many candles after the one that carried it.
    expiresAt: new Date(anchorMs + (s.confluence.smcWindowBars + 2) * TF_MS[snap.tf]),
  };
  let created = false;
  await db.transaction(async (tx) => {
    const [made] = await tx
      .insert(signalCandidates)
      .values({ signalId, symbol: snap.symbol, exchange: snap.exchange, direction: snap.direction, tf: snap.tf, state: "CANDIDATE", ...fresh })
      .onConflictDoNothing()
      .returning({ id: signalCandidates.signalId });
    if (made) created = true;
    if (made) await advance(tx, signalId, ["CANDIDATE"], "The screen found an SMC signal", { score: snap.setup.score, failing: snap.setup.failing });
    await tx.update(signalCandidates).set({ ...fresh, evaluations: sql`${signalCandidates.evaluations} + 1`, updatedAt: new Date() }).where(eq(signalCandidates.signalId, signalId));
  });
  if (created) emit("CANDIDATE_FOUND", signalId, `${snap.symbol} ${snap.tf} ${snap.direction}`, { score: snap.setup.score, failing: snap.setup.failing, regime: snap.basis?.regime?.regime ?? null });
  const { final } = await runAndStore(signalId, snap, await accountState(s), s);
  return final.decision === "APPROVED";
}

/** Ends setups whose SMC signal is too old and that never became a signal. */
export async function expireCandidates(now = Date.now()): Promise<number> {
  const old = await db
    .select({ id: signalCandidates.signalId, state: signalCandidates.state })
    .from(signalCandidates)
    .where(and(inArray(signalCandidates.state, ["CANDIDATE", "EVALUATING", "REJECTED", "DATA_UNAVAILABLE", "APPROVED"]), lt(signalCandidates.expiresAt, new Date(now)), sql`not exists (select 1 from signals s where s.signal_id = ${signalCandidates.signalId})`))
    .limit(200);
  for (const c of old) {
    try {
      await db.transaction((tx) => advance(tx, c.id, [c.state === "APPROVED" ? "CANCELLED" : "EXPIRED"], "The SMC signal is too old to act on"));
    } catch (err) {
      log("error", "candidate-not-expired", { signalId: c.id, error: (err as Error).message });
    }
  }
  return old.length;
}
