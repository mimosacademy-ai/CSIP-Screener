/**
 * The status on a signal card. It follows the stored state and the newest price by the same rules
 * as trade.ts, so a card moves with the price and the server confirms it seconds later. Pure.
 */
import type { RankedRow } from "@/lib/queries";

export const CARD_STATUSES = ["WAITING FOR TRIGGER", "ACTIVE / ENTRY VALID", "ENTRY MISSED", "TARGET HIT", "STOP LOSS HIT", "EXPIRED", "INVALIDATED"] as const;
export type CardStatus = (typeof CARD_STATUSES)[number];
export type CardState = {
  status: CardStatus;
  /** The price is in the entry zone, the window is open and the price is live. */
  enter: boolean;
  /** Still waiting or running. */
  open: boolean;
  note: string;
};

/** The five states of a signal's validity, and how a finished trade ended. */
export const LIFECYCLE = ["ACTIVE", "WAITING FOR ENTRY", "TRIGGERED", "INVALIDATED", "EXPIRED", "TARGET HIT", "STOP LOSS HIT"] as const;
export type Lifecycle = (typeof LIFECYCLE)[number];
const FILLED = ["ACTIVE", "TRIGGERED", "TP1_HIT", "TP2_HIT"];
/** ACTIVE: price is in the zone and the entry may be taken now. TRIGGERED: the entry was filled and the trade runs. */
export function lifecycleOf(entryStatus: string | null, s: Pick<CardState, "status" | "enter" | "open">): Lifecycle {
  if (s.open) return FILLED.includes(entryStatus ?? "") ? "TRIGGERED" : s.enter ? "ACTIVE" : "WAITING FOR ENTRY";
  if (s.status === "TARGET HIT" || s.status === "STOP LOSS HIT" || s.status === "INVALIDATED") return s.status;
  return "EXPIRED";
}

export type CardInput = Pick<RankedRow, "direction" | "entryStatus" | "zoneLow" | "zoneHigh" | "firstStop" | "stop" | "tp1" | "tp2" | "tp3" | "trail" | "expiresAt">;

/** `price` is null when there is no live price from the signal's own exchange. */
export function cardState(r: CardInput, price: number | null, now: number): CardState {
  const sign = r.direction === "LONG" ? 1 : -1;
  const reached = (level: number | null) => price !== null && level !== null && sign * (price - level) >= 0;
  const fellTo = (level: number | null) => price !== null && level !== null && sign * (price - level) <= 0;
  const inZone = price !== null && r.zoneLow !== null && r.zoneHigh !== null && price >= r.zoneLow && price <= r.zoneHigh;
  const inTime = r.expiresAt !== null && now < Date.parse(r.expiresAt);
  const over = (status: CardStatus, note: string): CardState => ({ status, enter: false, open: false, note });
  const running = (status: CardStatus, note: string, enter = false): CardState => ({ status, enter, open: true, note });

  switch (r.entryStatus) {
    case "MISSED_ENTRY":
      return over("ENTRY MISSED", "Price reached the first target without trading in the entry zone.");
    case "EXPIRED":
      return over("EXPIRED", "The entry window closed before price reached the zone.");
    case "INVALIDATED":
      return over("INVALIDATED", "Price reached the stop, or the structure turned, before entry.");
    case "CANCELLED":
      return over("INVALIDATED", "Withdrawn before entry.");
    case "STOP_LOSS_HIT":
      return over("STOP LOSS HIT", "The stop was reached before the first target.");
    case "TP3_HIT":
      return over("TARGET HIT", "Every target was reached.");
    case "CLOSED_BE":
      return over("TARGET HIT", "TP1 was reached; the rest closed at the entry price.");
    case "CLOSED_TRAIL":
      return over("TARGET HIT", "TP1 was reached; the trailing stop closed the rest in profit.");
    case "CLOSED_TIME":
      return over("EXPIRED", "Closed at market when the maximum holding time ran out.");
    case "TP1_HIT":
    case "TP2_HIT":
      if (fellTo(r.stop)) return over("TARGET HIT", "TP1 was reached; the rest has met its stop.");
      return running("TARGET HIT", `${r.entryStatus.slice(0, 3)} reached. The rest is still running; too late to enter.`);
    case "ACTIVE":
    case "TRIGGERED":
      if (fellTo(r.stop)) return over("STOP LOSS HIT", "The stop has been reached.");
      if (reached(r.tp1)) return running("TARGET HIT", "TP1 reached. Too late to enter.");
      if (price === null) return running("ACTIVE / ENTRY VALID", "Entry was triggered. There is no live price, so do not enter now.");
      if (inZone && inTime) return running("ACTIVE / ENTRY VALID", "Entry was triggered and price is still in the entry zone.", true);
      return running("ACTIVE / ENTRY VALID", inTime ? "Entry was triggered. Price has left the zone; do not chase it." : "Entry was triggered and the trade is running. The entry window has closed.");
    default: // waiting
      if (!inTime) return over("EXPIRED", "The entry window closed before price reached the zone.");
      if (price === null) return running("WAITING FOR TRIGGER", "There is no live price, so the entry cannot be checked.");
      if (fellTo(r.firstStop)) return over("INVALIDATED", "Price reached the stop before entry.");
      if (reached(r.tp1)) return over("ENTRY MISSED", "Price reached the first target without trading in the entry zone.");
      return inZone ? running("ACTIVE / ENTRY VALID", "Price is in the entry zone.", true) : running("WAITING FOR TRIGGER", "Waiting for price to reach the entry zone.");
  }
}

/** How far price is from the trigger, in percent of the trigger. Positive above it. */
export const distancePct = (price: number | null, trigger: number | null) => (price === null || !trigger ? null : ((price - trigger) / trigger) * 100);

/** Words for the rating the score already gives. They describe the setup, not the chance of winning. */
export const STRENGTH: Record<string, string> = { "A+": "Very strong", A: "Strong", B: "Moderate", NONE: "Weak" };
export const FRAME: Record<string, string> = { "15m": "M15", "1h": "H1", "4h": "H4" };

/** Decimals that show every level of one signal exactly: they are already rounded to the exchange's price step. */
export function decimalsOf(levels: Array<number | null>): number {
  return Math.min(12, Math.max(0, ...levels.map((v) => {
    if (v === null || !Number.isFinite(v)) return 0;
    const [mantissa, exponent] = String(v).split("e-");
    return (mantissa.split(".")[1] ?? "").length + Number(exponent ?? 0);
  })));
}
export const exact = (v: number | null, decimals: number) => (v === null || !Number.isFinite(v) ? "–" : v.toLocaleString("en-US", { minimumFractionDigits: decimals, maximumFractionDigits: decimals }));
