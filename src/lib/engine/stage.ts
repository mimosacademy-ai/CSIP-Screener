/**
 * One name for where a signal stands, from the exact status the monitor and the backtest use. The exact one is always
 * kept beside it, because two different ends can share a stage.
 */
export const STAGES = ["DETECTED", "PENDING_ENTRY", "ACTIVE", "TP_HIT", "SL_HIT", "EXPIRED", "INVALIDATED", "CANCELLED", "UNRESOLVED"] as const;
export type SignalStage = (typeof STAGES)[number];

/** `lost` means that its candles were never read to the end, long after it must have ended. */
export function stageOf(status: string, closed: boolean, tpHit: number, lost = false): SignalStage {
  if (lost) return "UNRESOLVED";
  if (!closed) return status === "WATCHING" ? "DETECTED" : status === "WAITING_FOR_ENTRY" ? "PENDING_ENTRY" : "ACTIVE";
  if (status === "STOP_LOSS_HIT") return "SL_HIT";
  if (status === "INVALIDATED") return "INVALIDATED";
  // Price ran to the first target without an entry, so nobody could have taken it.
  if (status === "MISSED_ENTRY" || status === "CANCELLED") return "CANCELLED";
  // The first target was reached, whatever stopped the rest of it.
  if (tpHit > 0) return "TP_HIT";
  // No entry in time, or held for the longest time and closed at the market.
  return "EXPIRED";
}
