/**
 * Current state of a published signal at a live price. Pure: the monitor stores the
 * result, API routes only display it. All transitions come from trade.ts, which the
 * backtest uses too.
 */
import { TF_MS, type AppSettings, type Direction, type EntryStatus, type Timeframe } from "@/lib/config";
import { fmtPrice } from "./confluence";
import { newTrade, roundTripCostPct, stepTrade, stopNow, type TradePlan, type TradeState } from "./trade";
import { projectSignalState, type SignalState } from "./signalState";

/** The columns of a stored signal that define its trade. */
export type StoredSignal = {
  direction: string;
  entryTf: string;
  triggerPrice: number;
  entryZoneLow: number;
  entryZoneHigh: number;
  entryPrice: number | null;
  stopLoss: number;
  tp1: number;
  tp2: number;
  tp3: number;
  entryStatus: string | null;
  confirmedAt: Date | string | null;
  detectedAt: Date | string;
  triggeredAt: Date | string | null;
  expiresAt: Date | string | null;
  exitAt: Date | string | null;
  exitPrice: number | null;
  realizedR: number | null;
  maxFavorableR: number | null;
  maxAdverseR: number | null;
  trailDistance?: number | null;
  maxHoldMs?: number | null;
};

const ms = (d: Date | string | null | undefined): number | null => (d ? new Date(d).getTime() : null);

export function planOf(sig: StoredSignal, s: AppSettings): TradePlan {
  const step = TF_MS[sig.entryTf as Timeframe];
  const confirmedMs = ms(sig.confirmedAt) ?? (ms(sig.detectedAt) as number);
  return {
    direction: sig.direction as Direction,
    entry: sig.triggerPrice,
    zoneLow: sig.entryZoneLow,
    zoneHigh: sig.entryZoneHigh,
    stop: sig.stopLoss,
    tp: [sig.tp1, sig.tp2, sig.tp3],
    confirmedMs,
    entryExpiresMs: ms(sig.expiresAt) ?? confirmedMs + s.entryExpiryCandles * step,
    maxHoldMs: sig.maxHoldMs ?? s.maxHoldBars * step,
    trail: sig.trailDistance ?? null,
  };
}

export function stateOf(sig: StoredSignal): TradeState {
  const filledMs = ms(sig.triggeredAt);
  const closedMs = ms(sig.exitAt);
  const status = (sig.entryStatus ?? "WAITING_FOR_ENTRY") as EntryStatus;
  return {
    ...newTrade(),
    phase: closedMs !== null ? "CLOSED" : filledMs !== null ? "OPEN" : "PENDING",
    status,
    fill: filledMs !== null ? (sig.entryPrice ?? sig.triggerPrice) : null,
    filledMs,
    tpHit: status === "TP3_HIT" ? 3 : status === "TP2_HIT" ? 2 : status === "TP1_HIT" ? 1 : 0,
    exit: sig.exitPrice,
    closedMs,
    mfe: sig.maxFavorableR ?? 0,
    mae: sig.maxAdverseR ?? 0,
    r: sig.realizedR,
  };
}

export type ValidityEvaluation = {
  entryStatus: EntryStatus;
  next: TradeState;
  insideEntryZone: boolean;
  /** Signed distance from the planned entry: positive when price has moved the signal's way. */
  entryDistancePct: number | null;
  ageBars: number;
  ageMs: number;
  /** Open result at the live price, before costs. */
  openR: number | null;
  /** The stop as it stands: the original one, entry, or the trailing stop. */
  stopNow: number;
  reason: string;
  /** V3.2 P0-5 canonical lifecycle state. */
  lifecycleState: SignalState;
  /** True only for a fresh, valid entry with complete data and no recorded fill. */
  actionable: boolean;
};

const REASONS: Record<EntryStatus, string> = {
  WAITING_FOR_ENTRY: "Price is outside the entry zone.",
  VALID_ENTRY: "Price is inside the entry zone.",
  TRIGGERED: "Entry filled.",
  ACTIVE: "Entry filled; the stop and targets are live.",
  MISSED_ENTRY: "Price reached TP1 without trading in the entry zone.",
  EXPIRED: "The entry window closed before price came back to the zone.",
  INVALIDATED: "Price reached the stop level, or structure turned, before entry.",
  CANCELLED: "Withdrawn before entry.",
  TP1_HIT: "TP1 reached: half closed, stop moved to entry.",
  TP2_HIT: "TP2 reached: a quarter still open, stop at entry.",
  TP3_HIT: "TP3 reached: fully closed.",
  STOP_LOSS_HIT: "Stop loss reached before TP1.",
  CLOSED_BE: "TP1 was taken, then the rest closed at the entry price.",
  CLOSED_TRAIL: "TP1 was taken, then the trailing stop closed the rest in profit.",
  CLOSED_TIME: "Closed at market when the maximum holding time ran out.",
};

export function statusReason(status: string): string {
  return REASONS[status as EntryStatus] ?? status;
}

export function evaluateEntryValidity(
  sig: StoredSignal,
  livePrice: number | null,
  s: AppSettings,
  now = Date.now(),
  options: { criticalDataComplete?: boolean } = {},
): ValidityEvaluation {
  const plan = planOf(sig, s);
  const prev = stateOf(sig);
  const price = typeof livePrice === "number" && Number.isFinite(livePrice) && livePrice > 0 ? livePrice : null;
  // Without a price nothing can be concluded, so the stored state stands.
  const next =
    price === null
      ? prev
      : stepTrade(plan, prev, { openMs: now, closeMs: now, open: price, high: price, low: price, close: price }, roundTripCostPct(s));
  const inside = price !== null && price >= plan.zoneLow && price <= plan.zoneHigh;
  const justFilled = prev.phase === "PENDING" && next.phase === "OPEN";
  const status: EntryStatus = justFilled ? "VALID_ENTRY" : next.status;
  const sign = plan.direction === "LONG" ? 1 : -1;
  const ageMs = Math.max(0, now - plan.confirmedMs);
  const risk = next.fill === null ? 0 : Math.abs(next.fill - plan.stop);
  // Canonical lifecycle projection. A fill only counts as IN_POSITION when it
  // is recorded on the stored signal (triggeredAt + entryPrice); a stored
  // row still waiting for entry becomes ACTIVE (and actionable) only while
  // fresh data shows price inside the valid entry zone.
  const criticalComplete = options.criticalDataComplete ?? true;
  const projection = projectSignalState({
    entryStatus: status,
    triggeredAt: sig.triggeredAt,
    entryPrice: sig.entryPrice,
    expiresAt: sig.expiresAt,
    exitAt: sig.exitAt,
    dataFresh: price !== null,
    criticalDataComplete: criticalComplete,
    inEntryZone: inside,
    nowMs: now,
  });
  return {
    entryStatus: status,
    next,
    insideEntryZone: inside,
    entryDistancePct: price === null ? null : (sign * (price - plan.entry) * 100) / plan.entry,
    ageBars: Math.floor(ageMs / TF_MS[sig.entryTf as Timeframe]),
    ageMs,
    openR: price !== null && next.phase === "OPEN" && risk > 0 ? (sign * (price - (next.fill as number))) / risk : null,
    stopNow: stopNow(plan, next),
    lifecycleState: projection.state,
    actionable: projection.actionable,
    reason:
      projection.state === "EXPIRED"
        ? REASONS.EXPIRED
        : !criticalComplete && prev.phase !== "CLOSED"
          ? "Critical data is missing; the signal is not actionable."
          : price === null && prev.phase !== "CLOSED"
            ? "No live price for this pair right now."
            : status === "WAITING_FOR_ENTRY"
              ? projection.actionable
                ? "Fresh price is inside the entry zone."
                : `Waiting for price to trade between ${fmtPrice(plan.zoneLow)} and ${fmtPrice(plan.zoneHigh)}.`
              : REASONS[status],
  };
}

/** Human-readable validity badge used across the UI. */
export function validityLabel(s: string): { text: string; tone: "bull" | "bear" | "pending" | "neutral" } {
  switch (s) {
    case "VALID_ENTRY":
      return { text: "VALID ENTRY", tone: "bull" };
    case "TRIGGERED":
      return { text: "TRIGGERED", tone: "bull" };
    case "ACTIVE":
      return { text: "ACTIVE", tone: "bull" };
    case "TP1_HIT":
      return { text: "TP1 HIT", tone: "bull" };
    case "TP2_HIT":
      return { text: "TP2 HIT", tone: "bull" };
    case "TP3_HIT":
      return { text: "TP3 HIT", tone: "bull" };
    case "WAITING_FOR_ENTRY":
      return { text: "WAITING FOR ENTRY", tone: "pending" };
    case "MISSED_ENTRY":
      return { text: "MISSED ENTRY", tone: "bear" };
    case "EXPIRED":
      return { text: "EXPIRED", tone: "neutral" };
    case "INVALIDATED":
      return { text: "INVALIDATED", tone: "bear" };
    case "CLOSED_BE":
      return { text: "CLOSED AT BREAKEVEN", tone: "bull" };
    case "CLOSED_TRAIL":
      return { text: "TRAILING STOP HIT", tone: "bull" };
    case "CLOSED_TIME":
      return { text: "TIME EXIT", tone: "neutral" };
    case "STOP_LOSS_HIT":
      return { text: "STOP LOSS HIT", tone: "bear" };
    default:
      return { text: s.replace(/_/g, " "), tone: "neutral" };
  }
}
