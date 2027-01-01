/**
 * States of a setup, from the screen to its end. Only the listed moves are possible,
 * and each one is stored in lifecycle_events in the same transaction as the change
 * it describes, so a database failure can never keep one without the other.
 */
import { eq, sql } from "drizzle-orm";
import { db } from "@/db";
import { lifecycleEvents, signalCandidates } from "@/db/schema";
import type { TradeState } from "./trade";

export const LIFECYCLE = [
  "CANDIDATE", "EVALUATING", "APPROVED", "WAITING_ENTRY", "ACTIVE", "IN_POSITION", "CLOSED", "REJECTED", "MISSED", "EXPIRED", "INVALIDATED", "CANCELLED", "DATA_UNAVAILABLE",
] as const;
export type LifecycleState = (typeof LIFECYCLE)[number];

const MOVES: Record<LifecycleState, readonly LifecycleState[]> = {
  CANDIDATE: ["EVALUATING", "EXPIRED"],
  EVALUATING: ["APPROVED", "REJECTED", "EXPIRED", "INVALIDATED", "DATA_UNAVAILABLE"],
  APPROVED: ["WAITING_ENTRY", "CANCELLED"],
  // ACTIVE is entry eligibility (fresh data + valid entry) before a fill is recorded.
  WAITING_ENTRY: ["ACTIVE", "MISSED", "IN_POSITION", "EXPIRED", "INVALIDATED", "CANCELLED", "DATA_UNAVAILABLE"],
  ACTIVE: ["IN_POSITION", "MISSED", "CLOSED", "EXPIRED", "INVALIDATED", "CANCELLED", "DATA_UNAVAILABLE"],
  // IN_POSITION requires a recorded simulated fill; legacy rows stored this as ACTIVE.
  IN_POSITION: ["CLOSED", "DATA_UNAVAILABLE"],
  // The state it was in before the interruption, or whatever the candles since then show.
  DATA_UNAVAILABLE: ["EVALUATING", "WAITING_ENTRY", "ACTIVE", "IN_POSITION", "CLOSED", "MISSED", "EXPIRED", "INVALIDATED", "CANCELLED"],
  // A rejected setup is looked at again when its next candle closes.
  REJECTED: ["EVALUATING", "EXPIRED"],
  CLOSED: [],
  MISSED: [],
  EXPIRED: [],
  INVALIDATED: [],
  CANCELLED: [],
};

export const TERMINAL: readonly LifecycleState[] = LIFECYCLE.filter((s) => MOVES[s].length === 0);

export const canMove = (from: LifecycleState | null, to: LifecycleState) => (from === null ? to === "CANDIDATE" : MOVES[from].includes(to));

/** The states a trade passes between two readings, in order. A gap can fill and close it at once. */
export function statesOf(before: TradeState, after: TradeState): LifecycleState[] {
  const out: LifecycleState[] = [];
  if (before.phase === "PENDING" && after.fill !== null) {
    // Entry became valid (ACTIVE), then the simulated fill was recorded (IN_POSITION).
    out.push("ACTIVE", "IN_POSITION");
  }
  if (before.phase !== "CLOSED" && after.phase === "CLOSED") {
    out.push(
      after.fill !== null ? "CLOSED"
        : after.status === "MISSED_ENTRY" ? "MISSED"
          : after.status === "INVALIDATED" ? "INVALIDATED"
            : after.status === "CANCELLED" ? "CANCELLED"
              : "EXPIRED",
    );
  }
  return out;
}

export type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

/** Moves a setup along `to` and records every step. Throws on a move that is not allowed. */
export async function advance(tx: Tx, signalId: string, to: LifecycleState[], reason: string, data: Record<string, unknown> = {}, at = new Date()): Promise<LifecycleState> {
  // The row lock keeps two writers from recording the same step twice.
  const [row] = await tx.select({ state: signalCandidates.state }).from(signalCandidates).where(eq(signalCandidates.signalId, signalId)).for("update");
  if (!row) throw new Error(`Unknown setup ${signalId}`);
  const [{ n }] = await tx.select({ n: sql<number>`coalesce(max(${lifecycleEvents.seq}), 0)::int` }).from(lifecycleEvents).where(eq(lifecycleEvents.signalId, signalId));
  let state = (n === 0 ? null : row.state) as LifecycleState | null;
  let seq = n;
  for (const next of to) {
    if (state === next) continue;
    if (!canMove(state, next)) throw new Error(`${signalId}: ${state ?? "nothing"} cannot become ${next}`);
    await tx.insert(lifecycleEvents).values({ signalId, seq: ++seq, fromState: state, toState: next, reason, data, at });
    state = next;
  }
  await tx.update(signalCandidates).set({ state: state as string, updatedAt: new Date() }).where(eq(signalCandidates.signalId, signalId));
  return state as LifecycleState;
}

/** The label the dashboard shows. It follows from the stored state and the live price, never from the score. */
export type ValidityLabel = "VALID TO ENTER" | "WAITING FOR ENTRY" | "ENTRY MISSED" | "EXPIRED" | "INVALIDATED" | "CANCELLED" | "ACTIVE" | "CLOSED" | "NO LIVE DATA";

export function validityOf(entryStatus: string, live: { fresh: boolean; inZone: boolean }, dataComplete = true): ValidityLabel {
  switch (entryStatus) {
    case "MISSED_ENTRY":
      return "ENTRY MISSED";
    case "EXPIRED":
    case "INVALIDATED":
    case "CANCELLED":
      return entryStatus;
    case "WAITING_FOR_ENTRY":
    case "VALID_ENTRY":
      return !live.fresh || !dataComplete ? "NO LIVE DATA" : live.inZone ? "VALID TO ENTER" : "WAITING FOR ENTRY";
    case "TRIGGERED":
    case "ACTIVE":
    case "TP1_HIT":
    case "TP2_HIT":
      return "ACTIVE";
    default:
      return "CLOSED";
  }
}
