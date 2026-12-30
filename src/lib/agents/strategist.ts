/** Agent 7: comparison, debate and decision. The rules here are the most any engine may allow. */
import type { AppSettings } from "@/lib/config";
import type { RiskDecision } from "./risk";
import type { AnalystId, Assessment, Debate, DebateTurn, Decision, Snapshot, Stance } from "./types";

/** An analyst objects when it takes the other side or rejects, with at least this confidence. */
export const OBJECTION = 60;

export type Consensus = { for: AnalystId[]; against: AnalystId[]; neutral: AnalystId[]; confidenceFor: number | null; confidenceAgainst: number | null };

const average = (list: Assessment[]) => (list.length ? Math.round(list.reduce((a, x) => a + x.confidence, 0) / list.length) : null);
const opposes = (a: Assessment, direction: string) => a.stance === "REJECT" || (a.stance !== "NEUTRAL" && a.stance !== direction);

export function consensusOf(list: Assessment[], direction: string): Consensus {
  const yes = list.filter((a) => a.stance === direction);
  const no = list.filter((a) => opposes(a, direction));
  const ids = (l: Assessment[]) => l.map((a) => a.agent as AnalystId);
  return { for: ids(yes), against: ids(no), neutral: ids(list.filter((a) => a.stance === "NEUTRAL")), confidenceFor: average(yes), confidenceAgainst: average(no) };
}

/** A clash worth debating: someone supports the setup and someone objects with real confidence. */
export function disagreement(list: Assessment[], direction: string): { supporter: Assessment; objector: Assessment } | null {
  const strongest = (l: Assessment[]) => [...l].sort((a, b) => b.confidence - a.confidence)[0];
  const supporter = strongest(list.filter((a) => a.stance === direction));
  const objector = strongest(list.filter((a) => opposes(a, direction) && a.confidence >= OBJECTION));
  return supporter && objector ? { supporter, objector } : null;
}

export type Speak = (speaker: Assessment, opponent: Assessment, round: number, turns: DebateTurn[]) => Promise<DebateTurn>;

/**
 * The rule engine's side of a debate. The speaker answers with its own evidence, points
 * at the readings of the opponent that support its view, and gives up confidence for
 * every strong reading it cannot answer.
 */
export function speakByRules(speaker: Assessment, opponent: Assessment, round: number): DebateTurn {
  const mine = speaker.evidence.filter((e) => e.supports === speaker.stance);
  const theirs = opponent.evidence.filter((e) => e.supports === opponent.stance);
  const inTheirs = opponent.evidence.filter((e) => e.supports === speaker.stance);
  // A rejection rests on execution, which direction readings cannot answer.
  const unanswered = speaker.stance === "REJECT" ? 0 : Math.max(0, theirs.length - mine.length - inTheirs.length) + (opponent.confidence > speaker.confidence ? 1 : 0);
  const confidence = Math.max(0, speaker.confidence - 10 * unanswered);
  const stance: Stance = confidence < OBJECTION && speaker.stance !== "REJECT" ? "NEUTRAL" : speaker.stance;
  return {
    round, agent: speaker.agent as AnalystId, position: stance, confidence, evidence: mine.slice(0, 3),
    counterarguments: [...inTheirs.map((e) => `Your own reading supports me: ${e.meaning}`), ...opponent.concerns.map((c) => `You already doubt this: ${c}`)].slice(0, 3),
    wouldChange: speaker.wouldChange, changedFrom: stance === speaker.stance ? null : speaker.stance, engine: "RULES",
  };
}

/** Bounded by rounds and by time. Returns the assessments as they stand afterwards. */
export async function debate(list: Assessment[], direction: string, opts: { maxRounds: number; deadlineMs: number; speak: Speak; now?: () => number }): Promise<{ list: Assessment[]; debate: Debate | null }> {
  const first = disagreement(list, direction);
  if (!first) return { list, debate: null };
  const now = opts.now ?? Date.now;
  let current = [...list];
  const turns: DebateTurn[] = [];
  let endedBy: Debate["endedBy"] = "ROUND_LIMIT";
  let round = 0;
  while (round < Math.max(1, opts.maxRounds)) {
    const clash = disagreement(current, direction);
    if (!clash) { endedBy = "RESOLVED"; break; }
    if (now() >= opts.deadlineMs) { endedBy = "TIMEOUT"; break; }
    round++;
    // Both speak on the same positions, so the order gives no advantage.
    const pair = [[clash.objector, clash.supporter], [clash.supporter, clash.objector]] as const;
    const spoken = await Promise.all(pair.map(([a, b]) => opts.speak(a, b, round, turns)));
    turns.push(...spoken);
    const moved = pair.some(([a], i) => a.stance !== spoken[i].position || a.confidence !== spoken[i].confidence);
    current = current.map((a) => {
      const said = spoken.find((x) => x.agent === a.agent);
      return said ? { ...a, stance: said.position, confidence: said.confidence } : a;
    });
    if (!moved) { endedBy = "NO_CHANGE"; break; }
  }
  if (endedBy === "ROUND_LIMIT" && !disagreement(current, direction)) endedBy = "RESOLVED";
  const changed = turns.filter((x) => x.changedFrom);
  return {
    list: current,
    debate: {
      trigger: `${first.objector.agent} (${first.objector.stance}, ${first.objector.confidence}) against ${first.supporter.agent} (${first.supporter.stance}, ${first.supporter.confidence})`,
      rounds: round, turns, endedBy,
      summary: changed.length ? changed.map((x) => `${x.agent} moved from ${x.changedFrom} to ${x.position}`).join("; ") : "No agent changed its position",
    },
  };
}

export type FinalDecision = { decision: Decision; reasons: string[]; consensus: Consensus };

/** Hard rules first. Nothing here can turn a veto, a failed gate or a low score into an approval. */
export function decide(snap: Snapshot, list: Assessment[], risk: RiskDecision, s: AppSettings): FinalDecision {
  const consensus = consensusOf(list, snap.direction);
  const { setup } = snap;
  const end = (decision: Decision, ...reasons: string[]): FinalDecision => ({ decision, reasons, consensus });
  if (snap.problems.length) return end("REJECTED", ...snap.problems);
  const failing = setup.gates.filter((g) => !g.pass);
  if (failing.length) {
    const why = failing.map((g) => `${g.name}: ${g.reason}`);
    if (failing.length <= 2 && setup.score >= s.minScore - 10) return end("WAIT_FOR_CONFIRMATION", ...why);
    return end(setup.score >= 60 ? "WATCHLIST" : "REJECTED", ...why);
  }
  // A full paper account does not make a setup wrong. It is judged like any other and marked.
  if (!risk.allowed && !risk.overLimit) return end("REJECTED", ...risk.checks.filter((c) => !c.pass).map((c) => `Risk veto, ${c.name.toLowerCase()}: ${c.detail}`));
  const objectors = list.filter((a) => opposes(a, snap.direction) && a.confidence >= OBJECTION);
  if (objectors.some((a) => a.stance === "REJECT") || objectors.length >= 2) return end("WATCHLIST", ...objectors.map((a) => `${a.agent}: ${a.summary}`));
  if (objectors.length) return end("WAIT_FOR_CONFIRMATION", `${objectors[0].agent}: ${objectors[0].summary}`);
  if (consensus.for.length < 2) return end("WAIT_FOR_CONFIRMATION", `Only ${consensus.for.length} of ${list.length} analysts support this direction`);
  return end("APPROVED", `All ${setup.gates.length} conditions pass with a score of ${setup.score}`, `${consensus.for.length} of ${list.length} analysts agree and none objects`,
    risk.allowed ? "The risk manager allows it" : `Over the paper account's limits, so it is not traded there: ${risk.checks.filter((c) => !c.pass).map((c) => `${c.name.toLowerCase()}, ${c.detail}`).join("; ")}`);
}

const CAUTION: Record<Decision, number> = { APPROVED: 0, WAIT_FOR_CONFIRMATION: 1, WATCHLIST: 2, REJECTED: 3 };
/** Any engine may be more careful than the rules, never less. */
export const moreCautious = (rules: Decision, proposed: Decision): Decision => (CAUTION[proposed] > CAUTION[rules] ? proposed : rules);
