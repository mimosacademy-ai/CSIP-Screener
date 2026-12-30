/**
 * The review every published signal gets when it ends. The original decision is rebuilt
 * only from the stored snapshot and the answers given then; what happened later is kept
 * apart in the evaluation.
 */
import { and, asc, desc, eq, inArray, isNull, ne, or } from "drizzle-orm";
import { z } from "zod";
import { askClaude, inventedNumbers } from "@/lib/agents/claude";
import { working } from "@/lib/agents/panel";
import { ROLES } from "@/lib/agents/roles";
import type { AgentId, Evidence, Snapshot } from "@/lib/agents/types";
import { db } from "@/db";
import { agentAssessments, agentDebates, improvementProposals, lifecycleEvents, marketSnapshots, paperTrades, riskDecisions, signalCandidates, signals, strategyVersions, tradeReviews } from "@/db/schema";
import { type AppSettings, type Timeframe, TF_MS } from "@/lib/config";
import { buildSeries } from "@/lib/engine/confluence";
import { OVER_LIMIT } from "@/lib/engine/paper";
import { getEffectiveSettings } from "@/lib/engine/presets";
import { regimeOf, regimeSide, type Regime } from "@/lib/engine/regime";
import { log, recordHealth } from "@/lib/health";
import { emit } from "@/lib/intel/orchestrator";
import { readFeatures } from "@/lib/indicators/features";
import { providerById } from "@/lib/providers/registry";
import { IDEA_OF, PATTERNS, type Pattern, patternsOf, type ReviewedTrade, suggest } from "./patterns";
import { createVersion } from "./versions";

export type ReviewKind = "EXECUTED" | "UNFILLED" | "EXPIRED" | "INVALIDATED" | "CANCELLED";

/** Missed means price left without coming to the zone; expired means the time ran out. */
export function kindOf(entryStatus: string, filled: boolean): ReviewKind {
  if (filled) return "EXECUTED";
  return entryStatus === "INVALIDATED" || entryStatus === "CANCELLED" || entryStatus === "EXPIRED" ? entryStatus : "UNFILLED";
}

export type Evaluation = {
  outcome: string;
  /** Null unless a paper trade was really opened. */
  netPnl: number | null;
  costs: number | null;
  realizedR: number | null;
  mfeR: number | null;
  maeR: number | null;
  minutes: number | null;
  /** From the signal to the fill. */
  minutesToEntry?: number | null;
  /** Share of the whole range travelled that went our way. */
  entryQuality: number | null;
  /** Share of the best open profit that was kept. */
  exitQuality: number | null;
  plannedRr: number | null;
  entrySlipPct: number | null;
  regimeAtSignal: Regime | null;
  regimeAtEnd: Regime | null;
  ambiguous: boolean;
};

type Paper = typeof paperTrades.$inferSelect;

export function evaluateOutcome(outcome: string, paper: Paper | null, regimeAtSignal: Regime | null, regimeAtEnd: Regime | null): Evaluation {
  const done = paper?.status === "CLOSED" && paper.fillPrice !== null;
  const r = done ? (paper.realizedR as number) : null;
  const [mfe, mae] = done ? [paper.mfeR ?? 0, Math.abs(paper.maeR ?? 0)] : [null, null];
  return {
    outcome, realizedR: r, mfeR: mfe, maeR: mae, regimeAtSignal, regimeAtEnd, ambiguous: paper?.ambiguous ?? false,
    netPnl: done ? paper.netPnl : null,
    costs: done ? (paper.fees ?? 0) + (paper.slippage ?? 0) + (paper.funding ?? 0) : null,
    minutes: done && paper.openedAt && paper.closedAt ? Math.round((paper.closedAt.getTime() - paper.openedAt.getTime()) / 60_000) : null,
    minutesToEntry: done && paper.openedAt ? Math.max(0, Math.round((paper.openedAt.getTime() - paper.createdAt.getTime()) / 60_000)) : null,
    entryQuality: mfe !== null && mae !== null && mfe + mae > 0 ? mfe / (mfe + mae) : null,
    exitQuality: r !== null && mfe ? Math.max(0, r) / mfe : null,
    plannedRr: paper?.plannedRr ?? null,
    entrySlipPct: done ? ((paper.fillPrice as number) / paper.plannedEntry - 1) * 100 * (paper.direction === "LONG" ? 1 : -1) : null,
  };
}

/** Ten questions about one trade, answered from what was stored. The last answer is something to test, never a rule. */
export function tenQuestions(given: Given[], snap: Snapshot, ev: Evaluation, patterns: Pattern[], past: { trades: number; averageR: number | null }): Array<{ question: string; answer: string }> {
  const frame = snap.frames[snap.tf];
  const regime = snap.basis?.regime;
  const side = (want: boolean) => given.flatMap((g) => ((g.evidence ?? []) as Evidence[]).filter((e) => (want ? e.supports === snap.direction : e.supports !== snap.direction && e.supports !== "NEUTRAL")).map((e) => e.meaning));
  const list = (v: string[]) => [...new Set(v)].slice(0, 4).join("; ");
  const executed = ev.realizedR !== null;
  const r = ev.realizedR ?? 0;
  const trend = regimeSide(ev.regimeAtSignal ?? "UNKNOWN");
  const against = trend !== 0 && trend !== (snap.direction === "LONG" ? 1 : -1);
  const riskValue = snap.setup.stop === null ? null : (Math.abs(snap.setup.entry - snap.setup.stop) / snap.setup.entry) * 100;
  const costPct = snap.basis ? 2 * (snap.basis.costs.feeRatePct + snap.basis.costs.slippagePct) + snap.basis.costs.fundingReservePct : null;
  const share = riskValue && costPct !== null ? costPct / riskValue : null;
  const idea = patterns.map((p) => IDEA_OF[p]).find(Boolean);
  const [answers] = answersOf(given, snap, ev, patterns);
  return [
    { question: "What were the conditions at the entry?", answer: `${words(regime?.regime ?? ev.regimeAtSignal ?? "UNKNOWN")} market on ${snap.tf}, ATR ${snap.setup.atrPct.toFixed(2)}% of price, volume ${frame?.features.relVolume == null ? "not known" : `${frame.features.relVolume.toFixed(1)} times its average`}` },
    { question: "Which indicators supported it?", answer: list(side(true)) || "None on record" },
    { question: "Which contradicted it?", answer: list(side(false)) || "None on record" },
    { question: "Did the market suit it?", answer: trend === 0 ? "There was no clear trend to go with or against" : against ? "No, it went against the trend of its own timeframe" : "Yes, it went with the trend of its own timeframe" },
    { question: "Was the entry timed well?", answer: answers?.entryTiming ?? "Not known" },
    { question: "Was the stop at a reasonable distance?", answer: answers?.stopPlacement ?? "Not known" },
    { question: "Did costs matter?", answer: share === null ? "Not known" : `They took ${(share * 100).toFixed(0)}% of the planned risk${share > 0.15 ? ", which is a lot" : ""}` },
    { question: "Did it go as the rules expect?", answer: !executed ? "There was no trade" : ev.outcome === "CLOSED_TIME" ? "No, it ran out of time" : r > 0 ? "Yes, it reached a target" : (ev.mfeR ?? 0) >= 1 ? "Partly, it was a full risk ahead before it turned" : "It ended at the stop, which the rules allow for" },
    { question: "Does it fit the earlier results?", answer: !executed ? "It adds to how often setups are filled" : past.trades < 20 || past.averageR === null ? `${past.trades} earlier trades are too few to say` : `The average of ${past.trades} earlier trades is ${past.averageR >= 0 ? "+" : ""}${past.averageR.toFixed(2)}R, this one made ${r >= 0 ? "+" : ""}${r.toFixed(2)}R` },
    { question: "What could be tested next?", answer: idea ?? "Nothing stood out. One trade is no reason to change a rule." },
  ];
}
const words = (v: string) => { const t = v.replace(/_/g, " ").toLowerCase(); return t.charAt(0).toUpperCase() + t.slice(1); };

/** The eight questions, answered by one agent from its own evidence. */
export type Answers = {
  agent: AgentId; worked: string; failed: string; usefulEvidence: string[]; misleadingEvidence: string[];
  regimeChanged: string; entryTiming: string; stopPlacement: string; betterFilter: string;
};

type Given = { agent: string; stance: string; confidence: number; evidence: unknown };

export function answersOf(given: Given[], snap: Snapshot, ev: Evaluation, patterns: Pattern[]): Answers[] {
  const executed = ev.realizedR !== null;
  const won = (ev.realizedR ?? 0) > 0;
  const { direction, setup } = snap;
  const regimeChanged = !ev.regimeAtEnd || !ev.regimeAtSignal ? "Not known" : ev.regimeAtEnd === ev.regimeAtSignal ? "No" : `Yes, from ${ev.regimeAtSignal} to ${ev.regimeAtEnd}`;
  const entryTiming = !executed ? "There was no entry" : (ev.maeR ?? 0) >= 0.6 && won ? "Premature: price first went most of the way to the stop" : patterns.includes("LATE_ENTRY") ? "Delayed: price was already stretched from EMA20" : patterns.includes("NO_FOLLOW_THROUGH") ? "Premature: the move had not started" : "On time";
  const stopPlacement = setup.stopAtr === null ? "Not known" : !executed ? `${setup.stopAtr.toFixed(2)} ATR away; it was not tested by a trade` : ev.outcome === "STOP_LOSS_HIT" ? (setup.stopAtr < 1.2 ? `Beyond the swept level but only ${setup.stopAtr.toFixed(2)} ATR away, within normal noise` : `Yes: ${setup.stopAtr.toFixed(2)} ATR away and beyond the swept level, so the idea was wrong`) : "Yes: it was not reached before the first target";
  const conditions = patterns.filter((p) => PATTERNS[p].kind === "CONDITION").map((p) => PATTERNS[p].label);
  const filter = won ? "No filter needed" : conditions.length ? `Possibly by: ${conditions.join("; ").toLowerCase()}` : "Nothing known at the entry stood out";
  return given
    .filter((g) => g.agent !== "STRATEGIST")
    .map((g) => {
      const evidence = (g.evidence ?? []) as Evidence[];
      const pro = evidence.filter((e) => e.supports === direction).map((e) => e.meaning);
      const con = evidence.filter((e) => e.supports !== direction && e.supports !== "NEUTRAL").map((e) => e.meaning);
      const agreed = g.stance === direction;
      const neutral = g.stance === "NEUTRAL";
      return {
        agent: g.agent as AgentId,
        worked: !executed ? "Nothing was traded, so nothing was proved" : won ? (agreed ? "The direction it supported" : neutral ? "The trade, on which it took no side" : "The trade, against its view") : agreed ? "Nothing; the direction was wrong" : neutral ? "Not taking a side" : "Its doubt about this trade",
        failed: !executed ? "The entry was never reached" : won ? (agreed ? "Nothing" : neutral ? "It saw no direction in a trade that worked" : "Its objection") : agreed ? `Its ${g.confidence} confidence in ${direction.toLowerCase()}` : neutral ? "It gave no warning" : "Its objection was not enough to stop the trade",
        usefulEvidence: executed ? (won ? pro : con).slice(0, 3) : [],
        misleadingEvidence: executed ? (won ? con : pro).slice(0, 3) : [],
        regimeChanged, entryTiming, stopPlacement, betterFilter: filter,
      };
    });
}

/** Regime on the signal's own timeframe and exchange at the last candle closed by `endMs`. */
async function regimeAt(symbol: string, exchange: string, tf: Timeframe, endMs: number, s: AppSettings): Promise<Regime | null> {
  try {
    const provider = providerById(exchange);
    if (!provider) return null;
    const bars = s.candlesPerTimeframe[tf];
    const candles = (await provider.getKlines({ symbol, tf, startMs: endMs - bars * TF_MS[tf], endMs, limit: bars })).filter((c) => c.closeTimeMs <= endMs);
    if (candles.length < 210) return null;
    return regimeOf(readFeatures(buildSeries(candles, s).features, candles, candles.length - 1));
  } catch {
    return null;
  }
}

const Conference = z.object({ lesson: z.string(), ideas: z.array(z.string()) });

export async function reviewSignal(signalId: string, s: AppSettings): Promise<boolean> {
  const [row] = await db
    .select({ sig: signals, candidate: signalCandidates, paper: paperTrades })
    .from(signals)
    .innerJoin(signalCandidates, eq(signalCandidates.signalId, signals.signalId))
    .leftJoin(paperTrades, eq(paperTrades.signalId, signals.signalId))
    .where(eq(signals.signalId, signalId));
  if (!row?.candidate.snapshotId) return false;
  const snapshotId = row.candidate.snapshotId;
  const [[snapshot], given, [talk], [risk], events] = await Promise.all([
    db.select().from(marketSnapshots).where(eq(marketSnapshots.id, snapshotId)),
    db.select().from(agentAssessments).where(eq(agentAssessments.snapshotId, snapshotId)),
    db.select().from(agentDebates).where(eq(agentDebates.snapshotId, snapshotId)),
    db.select().from(riskDecisions).where(eq(riskDecisions.snapshotId, snapshotId)),
    db.select().from(lifecycleEvents).where(eq(lifecycleEvents.signalId, signalId)).orderBy(asc(lifecycleEvents.seq)),
  ]);
  if (!snapshot) return false;
  const snap = snapshot.data as Snapshot;
  const outcome = row.sig.entryStatus ?? row.sig.status;
  const ended = row.sig.exitAt ?? row.sig.lastUpdatedAt;
  const regime = (row.candidate.regime as Regime | null) ?? null;
  const evaluation = evaluateOutcome(outcome, row.paper, regime, await regimeAt(row.sig.symbol, row.sig.exchange, row.sig.entryTf as Timeframe, ended.getTime(), s));
  const filled = evaluation.realizedR !== null;
  const patterns = patternsOf(snap, { filled, status: outcome, r: evaluation.realizedR, mfe: evaluation.mfeR ?? 0, mae: evaluation.maeR ?? 0 });
  const answers = answersOf(given, snap, evaluation, patterns);
  const original = {
    snapshotId, takenAt: snapshot.takenAt, candleCloseMs: snapshot.candleCloseMs, strategyVersion: snapshot.strategyVersion, score: snap.setup.score, rating: snap.setup.rating,
    entry: snap.setup.entry, stop: snap.setup.stop, targets: [snap.setup.tp1, snap.setup.tp2, snap.setup.tp3], decision: row.candidate.decision, reasons: row.candidate.reasons,
    assessments: given.map((g) => ({ agent: g.agent, stance: g.stance, confidence: g.confidence, summary: g.summary })), debate: talk?.summary ?? null, riskChecks: risk?.checks ?? null,
    events: events.filter((e) => e.at <= row.sig.detectedAt).map((e) => ({ to: e.toState, at: e.at, reason: e.reason })),
  };
  const earlier = (await reviewedTrades(row.sig.strategyVersion)).filter((t) => t.filled && t.r !== null);
  const questions = tenQuestions(given, snap, evaluation, patterns, { trades: earlier.length, averageR: earlier.length ? earlier.reduce((a, t) => a + (t.r as number), 0) / earlier.length : null });
  const lesson = !filled
    ? "Nothing was traded. This counts towards how often setups are filled, not towards results."
    : `${(evaluation.realizedR as number) > 0 ? "A gain" : "A loss"} of ${Math.abs(evaluation.realizedR as number).toFixed(2)}R after costs. ${patterns.length ? `It carries ${patterns.length} known pattern${patterns.length > 1 ? "s" : ""}.` : "It carries no known pattern."} One trade changes no rule.`;
  let conference: { lesson: string; ideas: string[]; engine: "RULES" | "CLAUDE" } = { lesson, ideas: patterns.map((p) => PATTERNS[p].label), engine: "RULES" };
  if (filled) {
    const facts = { knownAtDecision: { ...original, snapshot: snap }, whatHappened: evaluation, patterns: patterns.map((p) => PATTERNS[p].label), answers };
    const res = await askClaude({ agent: "LEARNING", purpose: "review", signalId, schema: Conference, input: facts, settings: s });
    if (res.ok && !inventedNumbers([res.data.lesson], facts).length) conference = { lesson: res.data.lesson.slice(0, 1000), ideas: res.data.ideas.slice(0, 2), engine: "CLAUDE" };
  }
  // The unique index makes a second review of the same signal impossible.
  const made = await db
    .insert(tradeReviews)
    .values({ signalId, kind: kindOf(outcome, filled), strategyVersion: row.sig.strategyVersion, original, evaluation: { ...evaluation, questions }, answers, conference, patterns, engine: conference.engine })
    .onConflictDoNothing()
    .returning({ id: tradeReviews.id });
  if (made.length) emit("SIGNAL_REVIEWED", signalId, `${row.sig.symbol} ${row.sig.entryTf} ${row.sig.direction}`, { outcome, r: evaluation.realizedR, patterns, version: row.sig.strategyVersion });
  return made.length > 0;
}

/** Reviewed trades of one version, for finding patterns. */
export async function reviewedTrades(version: string): Promise<ReviewedTrade[]> {
  const rows = await db.select({ kind: tradeReviews.kind, evaluation: tradeReviews.evaluation, patterns: tradeReviews.patterns }).from(tradeReviews).where(eq(tradeReviews.strategyVersion, version));
  return rows.filter((r) => r.kind !== "CANCELLED").map((r) => ({ filled: r.kind === "EXECUTED", r: (r.evaluation as Evaluation).realizedR, patterns: r.patterns as string[] }));
}

export const REQUIRED_VALIDATION = ["Backtest against the running version", "Walk-forward", "Out-of-sample", "Neighbouring values", "Higher costs", "Paper test on candles after the proposal"];

/** Stores a proposal and its version. The running version is not touched. */
export async function propose(p: { source: "AGENT" | "USER"; params: Record<string, number>; pattern?: string; hypothesis: string; evidence: unknown; ruleChange: unknown; affected: string; benefit: string; cost: string }, baseline: string): Promise<string> {
  return db.transaction(async (tx) => {
    const id = await createVersion(tx, p.params, baseline, p.source === "USER" ? "USER" : "SYSTEM", p.hypothesis);
    await tx.insert(improvementProposals).values({
      versionId: id, baselineId: baseline, source: p.source, pattern: p.pattern, hypothesis: p.hypothesis, evidence: p.evidence, ruleChange: p.ruleChange, affected: p.affected,
      expectedBenefit: p.benefit, disadvantages: p.cost, requiredValidation: REQUIRED_VALIDATION,
    });
    return id;
  });
}

async function proposeFromPatterns(s: AppSettings): Promise<void> {
  const base = s.strategyVersion;
  const trades = await reviewedTrades(base);
  const versions = await db.select({ params: strategyVersions.params, parent: strategyVersions.parentId }).from(strategyVersions);
  const [running] = await db.select({ params: strategyVersions.params }).from(strategyVersions).where(eq(strategyVersions.id, base));
  const merged = (p: object) => JSON.stringify(Object.entries({ ...(running?.params as object), ...p }).sort());
  const seen = new Set(versions.map((v) => JSON.stringify(Object.entries(v.params as object).sort())));
  const idea = suggest(trades, s, s.learning.minTradesForProposal, (p) => seen.has(merged(p)));
  if (!idea) return;
  const id = await propose(
    { source: "AGENT", params: { ...(running?.params as Record<string, number>), ...idea.params }, pattern: idea.pattern, hypothesis: idea.hypothesis, evidence: { ...idea.stat, reviewed: trades.length }, ruleChange: idea.change, affected: idea.affected, benefit: idea.benefit, cost: idea.cost },
    base,
  );
  log("info", "proposal", { version: id, pattern: idea.pattern });
}

const g = globalThis as typeof globalThis & { __reviewing?: boolean };

/** Reviews every ended signal that has none yet, so a restart or an error only delays a review. */
export async function reviewEnded(): Promise<number> {
  if (g.__reviewing) return 0;
  g.__reviewing = true;
  try {
    const waiting = await db
      .select({ id: signalCandidates.signalId })
      .from(signalCandidates)
      .innerJoin(signals, eq(signals.signalId, signalCandidates.signalId))
      .leftJoin(tradeReviews, eq(tradeReviews.signalId, signalCandidates.signalId))
      .leftJoin(paperTrades, eq(paperTrades.signalId, signalCandidates.signalId))
      .where(and(inArray(signalCandidates.state, ["CLOSED", "EXPIRED", "INVALIDATED", "CANCELLED"]), isNull(tradeReviews.id),
        // Without a paper trade there is no result to learn from, and it must not count as an entry that never filled.
        or(isNull(paperTrades.status), ne(paperTrades.status, OVER_LIMIT))))
      .orderBy(desc(signalCandidates.updatedAt))
      .limit(10);
    if (!waiting.length) return 0;
    const s = await getEffectiveSettings();
    let done = 0;
    for (const w of waiting) {
      try {
        if (await working("LEARNING", `Reviewing ${w.id.split("-")[1] ?? "a signal"}`, () => reviewSignal(w.id, s))) done++;
      } catch (err) {
        log("error", "review-failed", { signalId: w.id, error: (err as Error).message });
        void recordHealth("learning", "DEGRADED", (err as Error).message);
      }
    }
    if (done) {
      await proposeFromPatterns(s);
      void recordHealth("learning", "OK", "Reviews are up to date");
    }
    return done;
  } finally {
    g.__reviewing = false;
  }
}

export { ROLES };
