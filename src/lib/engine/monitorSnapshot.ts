/** Classify immutable publication costs before fetching bars or advancing a trade. */
import type { AppSettings } from "@/lib/config";
import type { ExecutionCostQuote } from "./execution";
import { isLiveCostQuote } from "./liveCosting";

export type MonitorSnapshotRow = {
  signalId: string;
  state: string;
  data: unknown | null;
  ownerSignalId?: string | null;
};

export type MonitorSnapshot = Omit<MonitorSnapshotRow, "signalId">;

export function indexMonitorSnapshots(rows: readonly MonitorSnapshotRow[]): Map<string, MonitorSnapshot> {
  return new Map(rows.map(({ signalId, state, data, ownerSignalId }) => [signalId, { state, data: data ?? null, ownerSignalId }]));
}

type SnapshotIdentity = {
  signalId: string;
  symbol: string;
  exchange: string;
  timeframe: string;
  direction: string;
  strategyVersion?: string | null;
  snapshotSignalId?: string | null;
  snapshotId?: string | null;
};

export type SnapshotDecision =
  | { action: "PROCESS"; quote: ExecutionCostQuote }
  | { action: "SKIP_TRANSIENT"; reason: string }
  | { action: "SKIP_UNAVAILABLE" }
  | { action: "MARK_UNAVAILABLE"; candidateState: string | null; reason: string };

const object = (value: unknown): Record<string, unknown> | undefined =>
  value !== null && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
const nonnegative = (value: unknown) => typeof value === "number" && Number.isFinite(value) && value >= 0;
const optionalNonnegative = (value: unknown) => value === undefined || nonnegative(value);
const executionNumbers = [
  "defaultMakerFeePct", "defaultTakerFeePct", "slippageVolatilityMultiplier", "slippageSpreadMultiplier",
  "slippageReferenceVolatilityPct", "slippageReferenceSpreadPct", "limitSlippageFactor", "missingFundingWindowPct",
];
function validExecution(value: unknown): boolean {
  if (value === undefined) return true;
  const cfg = object(value);
  if (!cfg || !executionNumbers.every((k) => optionalNonnegative(cfg[k]))) return false;
  if (cfg.fundingMode !== undefined && !["HYBRID", "HISTORICAL", "ESTIMATED"].includes(cfg.fundingMode as string)) return false;
  if (cfg.feesByExchange === undefined) return true;
  const fees = object(cfg.feesByExchange);
  return !!fees && Object.values(fees).every((value) => {
    const entry = object(value);
    return !!entry && nonnegative(entry.makerPct) && nonnegative(entry.takerPct);
  });
}

export function decideMonitorSnapshot(
  snap: MonitorSnapshot | undefined,
  queryError: string | null,
  { expected }: { settings?: AppSettings; expected: SnapshotIdentity },
): SnapshotDecision {
  if (queryError !== null) return { action: "SKIP_TRANSIENT", reason: queryError };
  const unavailable = (reason: string): SnapshotDecision => snap?.state === "DATA_UNAVAILABLE"
    ? { action: "SKIP_UNAVAILABLE" }
    : { action: "MARK_UNAVAILABLE", candidateState: snap?.state ?? null, reason };
  if (!snap || snap.data === null) return unavailable("Missing approved cost-basis snapshot");
  const value = object(snap.data);
  if (!value || typeof value.id !== "string" || !value.id || !Number.isSafeInteger(value.takenAtMs) || !nonnegative(value.takenAtMs)) {
    return unavailable("Malformed approved cost-basis snapshot");
  }
  if ((snap.ownerSignalId ?? expected.snapshotSignalId) !== expected.signalId || value.symbol !== expected.symbol || value.exchange !== expected.exchange ||
      value.tf !== expected.timeframe || value.direction !== expected.direction || value.instrument !== "USDT_PERPETUAL" ||
      (expected.strategyVersion != null && value.strategyVersion !== expected.strategyVersion) ||
      (expected.snapshotId != null && value.id !== expected.snapshotId)) {
    return unavailable("Approved cost-basis snapshot does not match signal identity");
  }
  const costs = object(object(value.basis)?.costs);
  if (!costs || costs.error !== undefined || !["feeRatePct", "slippagePct", "fundingReservePct"].every((key) => nonnegative(costs[key])) || !validExecution(costs.execution)) {
    return unavailable("Malformed or unavailable approved cost basis");
  }
  const quote = costs.quote;
  if (!isLiveCostQuote(quote) || (quote.costBasis !== "PUBLICATION_SNAPSHOT" && quote.costBasis !== "LEGACY_SNAPSHOT") ||
      !quote.fundingSource || typeof quote.fundingComplete !== "boolean") {
    return unavailable("Invalid or missing immutable approved cost quote");
  }
  // Never reconstruct costs from today's settings. Return a copy for consumers.
  return { action: "PROCESS", quote: { ...quote } };
}

export const SNAPSHOT_UNAVAILABLE_FROM = ["WAITING_ENTRY", "ACTIVE", "IN_POSITION"] as const;
