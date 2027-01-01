/**
 * V3.2 P0-5: canonical signal lifecycle.
 *
 * Entry eligibility is kept separate from trade execution status:
 *   entry eligibility: WAITING | ACTIVE | MISSED | INVALIDATED | EXPIRED
 *   execution overlay: NONE | IN_POSITION (only with a recorded simulated fill)
 *
 * The stored legacy columns (`signals.status`, `signals.entry_status` and
 * `signal_candidates.state`) are not rewritten; this pure projection adds the
 * deterministic canonical state on top of them, so existing rows stay readable
 * without a schema migration.
 */

export const SIGNAL_STATES = ["WAITING", "ACTIVE", "MISSED", "INVALIDATED", "EXPIRED", "IN_POSITION"] as const;
export type SignalState = (typeof SIGNAL_STATES)[number];

export const ENTRY_ELIGIBILITY_STATES = ["WAITING", "ACTIVE", "MISSED", "INVALIDATED", "EXPIRED"] as const;
export type EntryEligibility = (typeof ENTRY_ELIGIBILITY_STATES)[number];
export type ExecutionStatus = "NONE" | "IN_POSITION";

export type SignalStateFacts = {
  /** Legacy signals.entry_status. */
  entryStatus?: string | null;
  /** Legacy signal_candidates.state. */
  candidateState?: string | null;
  triggeredAt?: Date | string | null;
  entryPrice?: number | null;
  expiresAt?: Date | string | null;
  exitAt?: Date | string | null;
  /** True when a simulated fill is actually recorded (paper trade fill row). */
  simulatedFillRecorded?: boolean;
  /** Fresh market data for this signal's pinned venue. */
  dataFresh: boolean;
  /** False when critical data (cost basis, venue identity, etc.) is missing. */
  criticalDataComplete?: boolean;
  /** Live price is inside the entry zone (and direction-valid). */
  inEntryZone: boolean;
  nowMs: number;
};

export type SignalStateProjection = {
  /** One of the six required canonical states. */
  state: SignalState;
  /** True only for a fresh, valid entry with complete data and no fill yet. */
  actionable: boolean;
  entryEligibility: EntryEligibility;
  executionStatus: ExecutionStatus;
  /** Terminal entry outcome or closed filled trade. Never becomes actionable again. */
  terminal: boolean;
  /** True when a filled position has been closed (final outcome is in signals.exit_at). */
  closed: boolean;
  reason: string;
};

const asMs = (v: Date | string | null | undefined): number | null => {
  if (v === null || v === undefined) return null;
  const n = v instanceof Date ? v.getTime() : Date.parse(v);
  return Number.isFinite(n) ? n : null;
};
const finitePositive = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v) && v > 0;

export function projectSignalState(f: SignalStateFacts): SignalStateProjection {
  const entry = f.entryStatus ?? null;
  const candidate = f.candidateState ?? null;
  const exitMs = asMs(f.exitAt);
  const closed = exitMs !== null;
  // IN_POSITION requires an actually recorded simulated fill (live trigger time
  // plus a valid recorded fill price, or an explicit paper-record flag). Flags
  // or candidate labels alone are never enough.
  const fillRecorded =
    f.simulatedFillRecorded === true ||
    (asMs(f.triggeredAt) !== null && finitePositive(f.entryPrice));

  if (fillRecorded) {
    const eligibility: EntryEligibility = "ACTIVE";
    return {
      state: "IN_POSITION",
      actionable: false,
      entryEligibility: eligibility,
      executionStatus: "IN_POSITION",
      terminal: closed,
      closed,
      reason: closed
        ? "Simulated position is closed; outcome is recorded in the signal exit fields."
        : "A simulated fill is recorded; the position is open.",
    };
  }

  const missed = entry === "MISSED_ENTRY" || candidate === "MISSED";
  if (missed) {
    return {
      state: "MISSED", actionable: false, entryEligibility: "MISSED", executionStatus: "NONE",
      terminal: true, closed: false, reason: "Price left the entry zone and reached TP1 before entry.",
    };
  }

  const invalidated = entry === "INVALIDATED" || candidate === "INVALIDATED" || entry === "CANCELLED" || candidate === "CANCELLED";
  if (invalidated) {
    return {
      state: "INVALIDATED", actionable: false, entryEligibility: "INVALIDATED", executionStatus: "NONE",
      terminal: true, closed: false, reason: "Setup invalidated or withdrawn before entry.",
    };
  }

  const expiresMs = asMs(f.expiresAt);
  const expired = entry === "EXPIRED" || candidate === "EXPIRED" || (expiresMs !== null && f.nowMs >= expiresMs);
  if (expired) {
    return {
      state: "EXPIRED", actionable: false, entryEligibility: "EXPIRED", executionStatus: "NONE",
      terminal: true, closed: false, reason: "Entry window closed without a fill. A new valid setup is required.",
    };
  }

  // A candidate label of IN_POSITION without a recorded fill is never trusted.
  if (f.criticalDataComplete === false) {
    return {
      state: "WAITING", actionable: false, entryEligibility: "WAITING", executionStatus: "NONE",
      terminal: false, closed, reason: "Critical data is missing; the signal is not actionable.",
    };
  }
  if (!f.dataFresh) {
    return {
      state: "WAITING", actionable: false, entryEligibility: "WAITING", executionStatus: "NONE",
      terminal: false, closed, reason: "Market data is stale; an old price can never make a signal actionable.",
    };
  }
  if (f.inEntryZone) {
    return {
      state: "ACTIVE", actionable: true, entryEligibility: "ACTIVE", executionStatus: "NONE",
      terminal: false, closed, reason: "Fresh data and price is inside the valid entry conditions.",
    };
  }
  return {
    state: "WAITING", actionable: false, entryEligibility: "WAITING", executionStatus: "NONE",
    terminal: false, closed, reason: "Waiting for price to reach the entry conditions with fresh data.",
  };
}

/** Map a legacy candidate lifecycle state to the canonical projection (for display). */
export function projectCandidateState(
  candidateState: string | null | undefined,
  facts: Omit<SignalStateFacts, "candidateState">,
): SignalStateProjection {
  return projectSignalState({ ...facts, candidateState });
}
