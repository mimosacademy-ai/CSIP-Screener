/**
 * V3.2 P0-7: pure helpers for the signal monitor's cost-basis snapshot lookup.
 *
 * The monitor must reuse the immutable approved snapshot for every signal and
 * must never fabricate costs. A missing snapshot is a per-signal data problem
 * (mark the signal unavailable once, then stay quiet), while a failed snapshot
 * query is a transient database problem (skip the pass and retry).
 */

export type MonitorSnapshotRow = {
  signalId: string;
  state: string;
  data: unknown | null;
};

export type MonitorSnapshot = { state: string; data: unknown | null };

export function indexMonitorSnapshots(rows: readonly MonitorSnapshotRow[]): Map<string, MonitorSnapshot> {
  const out = new Map<string, MonitorSnapshot>();
  for (const row of rows) out.set(row.signalId, { state: row.state, data: row.data ?? null });
  return out;
}

export type SnapshotDecision =
  | { action: "PROCESS"; data: unknown }
  | { action: "SKIP_TRANSIENT"; reason: string }
  | { action: "SKIP_UNAVAILABLE" }
  | { action: "MARK_UNAVAILABLE"; candidateState: string | null; reason: string };

export function decideMonitorSnapshot(
  snap: MonitorSnapshot | undefined,
  queryError: string | null,
): SnapshotDecision {
  if (queryError !== null) return { action: "SKIP_TRANSIENT", reason: queryError };
  if (!snap || snap.data === null) {
    if (snap?.state === "DATA_UNAVAILABLE") return { action: "SKIP_UNAVAILABLE" };
    return {
      action: "MARK_UNAVAILABLE",
      candidateState: snap?.state ?? null,
      reason: "Missing approved cost-basis snapshot",
    };
  }
  return { action: "PROCESS", data: snap.data };
}

/** Candidate states that may be moved to DATA_UNAVAILABLE when critical cost basis is missing. */
export const SNAPSHOT_UNAVAILABLE_FROM = ["WAITING_ENTRY", "ACTIVE", "IN_POSITION"] as const;
