/** Locked forward-paper evidence and its promotion checks. Replay is not paper evidence. */
import { and, asc, eq, gte, isNotNull, lte } from "drizzle-orm";
import { db } from "@/db";
import { improvementProposals, paperTrades, strategyVersions } from "@/db/schema";
import type { Tx } from "@/lib/engine/lifecycle";
import { FORWARD_GATE_DAYS, FORWARD_GATE_TRADES } from "@/lib/config";

export { FORWARD_GATE_DAYS, FORWARD_GATE_TRADES } from "@/lib/config";
export const DAY_MS = 86_400_000;

export type ForwardPaperTrade = {
  signalMs: number;
  exitMs: number;
  r: number;
  /** Fees, slippage, funding and net PnL were all recorded. */
  costComplete: boolean;
};

export type ForwardGateEvidence = {
  versionId: string;
  baselineId: string;
  sinceMs: number;
  elapsedDays: number;
  candidate: ForwardPaperTrade[];
  baseline: ForwardPaperTrade[];
};

export type ForwardGateCheck = { name: string; pass: boolean; detail: string };

const finite = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
const average = (rows: ForwardPaperTrade[]): number | null => rows.length
  ? rows.reduce((sum, row) => sum + row.r, 0) / rows.length
  : null;

/**
 * Reads only closed, filled paper rows created and closed after the proposal.
 * Incomplete cost rows remain visible in the evidence counts but cannot qualify.
 */
export async function loadForwardGateEvidence(
  versionId: string,
  baselineId?: string,
  now = Date.now(),
  tx?: Tx,
): Promise<ForwardGateEvidence> {
  if (!Number.isFinite(now)) throw new Error("Forward gate requires a valid time");
  const read = tx ?? (db as unknown as Tx);
  const [version] = await read.select({ id: strategyVersions.id }).from(strategyVersions).where(eq(strategyVersions.id, versionId)).limit(1);
  if (!version) throw new Error(`Unknown version ${versionId}`);
  const [proposal] = await read.select({ baselineId: improvementProposals.baselineId, createdAt: improvementProposals.createdAt })
    .from(improvementProposals).where(eq(improvementProposals.versionId, versionId)).limit(1);
  if (!proposal) throw new Error(`Version ${versionId} has no proposal timestamp`);
  const baseline = baselineId ?? proposal.baselineId;
  if (!baseline) throw new Error(`Version ${versionId} has no baseline`);
  const sinceMs = proposal.createdAt.getTime();

  const readTrades = async (id: string): Promise<ForwardPaperTrade[]> => {
    const rows = await read.select({
      createdAt: paperTrades.createdAt,
      closedAt: paperTrades.closedAt,
      fillPrice: paperTrades.fillPrice,
      realizedR: paperTrades.realizedR,
      fees: paperTrades.fees,
      slippage: paperTrades.slippage,
      funding: paperTrades.funding,
      netPnl: paperTrades.netPnl,
    }).from(paperTrades).where(and(
      eq(paperTrades.strategyVersion, id),
      eq(paperTrades.status, "CLOSED"),
      gte(paperTrades.createdAt, new Date(sinceMs)),
      gte(paperTrades.closedAt, new Date(sinceMs)),
      lte(paperTrades.closedAt, new Date(now)),
      isNotNull(paperTrades.fillPrice),
      isNotNull(paperTrades.realizedR),
    )).orderBy(asc(paperTrades.closedAt));
    return rows.flatMap((row) => {
      if (!row.closedAt || !finite(row.realizedR) || row.closedAt.getTime() < row.createdAt.getTime()) return [];
      return [{
        signalMs: row.createdAt.getTime(),
        exitMs: row.closedAt.getTime(),
        r: row.realizedR,
        costComplete: [row.fees, row.slippage, row.funding, row.netPnl].every(finite),
      }];
    });
  };
  const [candidate, baselineRows] = await Promise.all([readTrades(versionId), readTrades(baseline)]);
  return { versionId, baselineId: baseline, sinceMs, elapsedDays: (now - sinceMs) / DAY_MS, candidate, baseline: baselineRows };
}

/** The same fixed checks are used by validation and by every promotion transition. */
export function forwardGateChecks(e: ForwardGateEvidence): ForwardGateCheck[] {
  const candidateComplete = e.candidate.filter((t) => t.costComplete);
  const baselineComplete = e.baseline.filter((t) => t.costComplete);
  const candidateAverage = average(candidateComplete);
  const baselineAverage = average(baselineComplete);
  const result = (n: number | null) => n === null ? "unknown" : `${n >= 0 ? "+" : ""}${n.toFixed(3)}R`;
  return [
    {
      name: "Forward paper window",
      pass: e.elapsedDays >= FORWARD_GATE_DAYS,
      detail: `${Math.floor(Math.max(0, e.elapsedDays))} of ${FORWARD_GATE_DAYS} elapsed days since the proposal`,
    },
    {
      name: "Closed post-proposal paper trades",
      pass: candidateComplete.length >= FORWARD_GATE_TRADES,
      detail: `${candidateComplete.length} of ${FORWARD_GATE_TRADES} closed, filled paper trades with explicit costs`,
    },
    {
      name: "Paper cost provenance",
      pass: e.candidate.every((t) => t.costComplete) && e.baseline.every((t) => t.costComplete),
      detail: `${e.candidate.length - candidateComplete.length} candidate and ${e.baseline.length - baselineComplete.length} baseline rows have incomplete costs`,
    },
    {
      name: "Paper result",
      pass: candidateAverage !== null && baselineAverage !== null && candidateAverage > 0 && candidateAverage > baselineAverage,
      detail: `candidate ${result(candidateAverage)} (${candidateComplete.length}) against baseline ${result(baselineAverage)} (${baselineComplete.length}); candidate must be positive and better`,
    },
  ];
}

/** Null only when every locked check passes. */
export function forwardGateProblem(e: ForwardGateEvidence): string | null {
  const failed = forwardGateChecks(e).find((check) => !check.pass);
  return failed ? `${failed.name}: ${failed.detail}` : null;
}
