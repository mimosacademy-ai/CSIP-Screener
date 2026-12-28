/**
 * Runs the panel on one setup: five independent assessments of the same snapshot, a
 * bounded debate when they clash, the risk decision, the final decision, and a full
 * record of all of it. The rules always run; Claude is asked only about setups that
 * already pass every fixed condition and the risk manager.
 */
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { agentAssessments, agentDebates, marketSnapshots, riskDecisions, signalCandidates } from "@/db/schema";
import type { AppSettings } from "@/lib/config";
import { advance, type LifecycleState } from "@/lib/engine/lifecycle";
import { log, recordHealth } from "@/lib/health";
import { askClaude, AssessmentAnswer, bound, CLAUDE_MODEL, DebateAnswer, groundEvidence, inventedNumbers, StrategistAnswer } from "./claude";
import { decideRisk, type AccountState, type RiskDecision } from "./risk";
import { isAnalyst, PROMPT_VERSION, viewFor } from "./roles";
import { assessByRules } from "./rules";
import { debate, decide, moreCautious, speakByRules, type FinalDecision, type Speak } from "./strategist";
import { ANALYSTS, type AgentId, type AnalystId, type Assessed, type Debate, type Snapshot } from "./types";

/* ------------------------------ what the agents are doing now ------------------------------ */

type Activity = { task: string | null; since: number | null; lastRunAt: number | null; lastError: string | null; lastEngine: string | null };
const g = globalThis as typeof globalThis & { __agentActivity?: Map<AgentId, Activity> };
const activity = (g.__agentActivity ??= new Map());
const idle: Activity = { task: null, since: null, lastRunAt: null, lastError: null, lastEngine: null };
export const agentActivity = (a: AgentId): Activity => activity.get(a) ?? idle;

/** Marks an agent busy for exactly as long as its work takes. */
export async function working<T>(agent: AgentId, task: string, run: () => Promise<T> | T): Promise<T> {
  const before = agentActivity(agent);
  activity.set(agent, { ...before, task, since: Date.now() });
  try {
    const out = await run();
    const engine = (out as { engine?: string } | null)?.engine ?? "RULES";
    activity.set(agent, { task: null, since: null, lastRunAt: Date.now(), lastError: null, lastEngine: engine });
    return out;
  } catch (err) {
    activity.set(agent, { ...before, task: null, since: null, lastRunAt: Date.now(), lastError: (err as Error).message.slice(0, 200) });
    throw err;
  }
}

/* ------------------------------ one agent ------------------------------ */

export async function assess(agent: AnalystId, snap: Snapshot, s: AppSettings, signalId: string, useClaude: boolean): Promise<Assessed> {
  const started = Date.now();
  const rules = assessByRules(agent, snap, s);
  const byRules = (fallbackReason: string | null): Assessed => ({ ...rules, engine: "RULES", model: null, fallbackReason, durationMs: Date.now() - started });
  if (!useClaude) return byRules(null);
  const view = viewFor(agent, snap);
  const res = await askClaude({ agent, purpose: "assessment", signalId, schema: AssessmentAnswer, input: { snapshot: view }, settings: s });
  if (!res.ok) return byRules(res.reason);
  const a = res.data;
  const evidence = groundEvidence(a.evidence, view);
  if (!evidence) return byRules("The answer cited a field that does not exist");
  if (a.stance !== "NEUTRAL" && evidence.length < 2) return byRules("The answer gave too little evidence");
  const invented = inventedNumbers([a.summary, ...a.evidence.map((e) => e.meaning), ...a.concerns], view);
  if (invented.length) return byRules(`The answer used numbers that are not in the data: ${invented.slice(0, 3).join(", ")}`);
  // Execution limits are arithmetic. Claude may add a rejection but not remove one.
  if (rules.stance === "REJECT" && a.stance !== "REJECT") return byRules("The fixed execution limits reject this setup");
  return {
    agent, stance: a.stance, confidence: bound(a.confidence), summary: a.summary.slice(0, 600), evidence, concerns: a.concerns.slice(0, 6), wouldChange: a.wouldChange.slice(0, 4),
    output: rules.output, engine: "CLAUDE", model: res.model, fallbackReason: null, durationMs: Date.now() - started,
  };
}

const speaker = (snap: Snapshot, s: AppSettings, signalId: string, useClaude: boolean): Speak => async (me, other, round, turns) => {
  const rules = speakByRules(me, other, round);
  if (!useClaude) return rules;
  const view = viewFor(me.agent, snap);
  const plain = ({ agent, stance, confidence, summary, evidence, concerns }: typeof me) => ({ agent, stance, confidence, summary, evidence, concerns });
  const res = await askClaude({
    agent: me.agent, purpose: "debate", signalId, schema: DebateAnswer, settings: s,
    input: { task: `Debate round ${round}. Defend or revise your position. Answer the opponent's evidence. Cite only fields in your own snapshot.`, snapshot: view, yours: plain(me), opponent: plain(other), earlier: turns },
  });
  if (!res.ok) return rules;
  const evidence = groundEvidence(res.data.evidence, view);
  const known = { view, me: plain(me), other: plain(other), turns };
  if (!evidence || inventedNumbers([...res.data.counterarguments, ...res.data.evidence.map((e) => e.meaning)], known).length) return rules;
  const position = me.stance === "REJECT" ? "REJECT" : res.data.position;
  return {
    round, agent: rules.agent, position, confidence: bound(res.data.confidence), evidence, counterarguments: res.data.counterarguments.slice(0, 4), wouldChange: res.data.wouldChange.slice(0, 4),
    changedFrom: position === me.stance ? null : me.stance, engine: "CLAUDE",
  };
};

/* ------------------------------ the panel ------------------------------ */

export type PanelResult = { final: FinalDecision; assessments: Assessed[]; debate: Debate | null; risk: RiskDecision };

/** Pure apart from Claude: nothing is stored here. */
export async function runPanel(snap: Snapshot, account: AccountState, s: AppSettings, signalId: string): Promise<PanelResult> {
  const risk = await working("RISK", `Checking ${snap.symbol}`, () => decideRisk(snap, account, s));
  const eligible = snap.problems.length === 0 && snap.setup.gates.every((x) => x.pass) && risk.allowed;
  const independent = await Promise.all(ANALYSTS.map((a) => working(a, `Assessing ${snap.symbol} ${snap.direction.toLowerCase()}`, () => assess(a, snap, s, signalId, eligible))));
  return working("STRATEGIST", `Deciding on ${snap.symbol}`, async () => {
    const talked = await debate(independent, snap.direction, { maxRounds: s.agents.maxDebateRounds, deadlineMs: Date.now() + 2 * s.agents.callTimeoutMs, speak: speaker(snap, s, signalId, eligible) });
    const final = decide(snap, talked.list, risk, s);
    let engine: Pick<Assessed, "engine" | "model" | "fallbackReason"> = { engine: "RULES", model: null, fallbackReason: null };
    const started = Date.now();
    if (final.decision === "APPROVED") {
      const facts = { setup: viewFor("STRATEGIST", snap), assessments: talked.list.map(({ agent, stance, confidence, summary, concerns }) => ({ agent, stance, confidence, summary, concerns })), debate: talked.debate, risk: { allowed: risk.allowed, checks: risk.checks }, allowed: final.decision };
      const res = await askClaude({ agent: "STRATEGIST", purpose: "decision", signalId, schema: StrategistAnswer, input: facts, settings: s });
      if (!res.ok) engine.fallbackReason = res.reason;
      else if (inventedNumbers([res.data.rationale], facts).length) engine.fallbackReason = "The rationale used numbers that are not in the data";
      else {
        final.decision = moreCautious(final.decision, res.data.decision);
        final.reasons = [res.data.rationale.slice(0, 800), ...final.reasons];
        engine = { engine: "CLAUDE", model: res.model, fallbackReason: null };
      }
    }
    const { consensus } = final;
    const strategist: Assessed = {
      agent: "STRATEGIST", stance: final.decision === "APPROVED" ? snap.direction : final.decision === "REJECTED" ? "REJECT" : "NEUTRAL",
      confidence: consensus.confidenceFor ?? 0, summary: final.reasons[0] ?? final.decision, evidence: [], concerns: talked.debate ? [talked.debate.summary] : [], wouldChange: [],
      output: { decision: final.decision, consensus }, ...engine, durationMs: Date.now() - started,
    };
    // Stored as given before the debate; the debate's turns show who moved.
    return { final, assessments: [...independent, strategist], debate: talked.debate, risk, engine: engine.engine };
  });
}

/** Runs the panel and stores the snapshot, every answer and the decision together. */
export async function evaluateCandidate(signalId: string, snap: Snapshot, account: AccountState, s: AppSettings): Promise<PanelResult> {
  await db.transaction(async (tx) => {
    await advance(tx, signalId, ["EVALUATING"], "The panel is looking at the setup", { candleCloseMs: snap.candleCloseMs });
    await tx.insert(marketSnapshots).values({
      id: snap.id, signalId, exchange: snap.exchange, instrument: snap.instrument, symbol: snap.symbol, tf: snap.tf, candleCloseMs: snap.candleCloseMs,
      strategyVersion: snap.strategyVersion, data: snap, takenAt: new Date(snap.takenAtMs),
    });
  });
  let result: PanelResult;
  try {
    result = await runPanel(snap, account, s, signalId);
    void recordHealth("agents", "OK", "The panel is answering");
  } catch (err) {
    log("error", "panel-failed", { signalId, error: (err as Error).message });
    void recordHealth("agents", "DEGRADED", (err as Error).message);
    throw err;
  }
  const { final, assessments, debate: talk, risk } = result;
  await db.transaction(async (tx) => {
    await tx.insert(agentAssessments).values(
      assessments.map((a) => ({
        signalId, snapshotId: snap.id, agent: a.agent, stance: a.stance, confidence: a.confidence, summary: a.summary, evidence: a.evidence, concerns: a.concerns,
        output: { ...a.output, wouldChange: a.wouldChange }, engine: a.engine, fallbackReason: a.fallbackReason, model: a.model, promptVersion: PROMPT_VERSION, durationMs: a.durationMs,
      })),
    );
    if (talk) {
      const engines = new Set(talk.turns.map((t) => t.engine));
      await tx.insert(agentDebates).values({ signalId, snapshotId: snap.id, trigger: talk.trigger, rounds: talk.rounds, turns: talk.turns, endedBy: talk.endedBy, summary: talk.summary, engine: engines.size > 1 ? "MIXED" : ([...engines][0] ?? "RULES") });
    }
    await tx.insert(riskDecisions).values({ signalId, snapshotId: snap.id, allowed: risk.allowed, checks: risk.checks, size: risk.size, account: risk.account });
    const next: LifecycleState | null = snap.problems.length ? "DATA_UNAVAILABLE" : final.decision === "APPROVED" ? "APPROVED" : final.decision === "REJECTED" ? "REJECTED" : null;
    if (next) await advance(tx, signalId, [next], final.reasons[0] ?? final.decision, { decision: final.decision });
    await tx.update(signalCandidates).set({ decision: final.decision, reasons: final.reasons, consensus: final.consensus, snapshotId: snap.id, updatedAt: new Date() }).where(eq(signalCandidates.signalId, signalId));
  });
  return result;
}

export { isAnalyst, CLAUDE_MODEL };
