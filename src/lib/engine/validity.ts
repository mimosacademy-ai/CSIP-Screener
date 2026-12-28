/**
 * ENTRY VALIDITY ENGINE (V3, mandatory feature).
 *
 * A technically strong signal is NOT automatically actionable. This engine
 * continuously re-evaluates whether the price is still inside the acceptable
 * entry zone using the LIVE price, without re-running the six-indicator analysis
 * on every tick. Indicator-dependent validity is only refreshed on confirmed
 * candle updates.
 *
 * Statuses produced here:
 *   WAITING_FOR_ENTRY / VALID_ENTRY / TRIGGERED / ACTIVE / MISSED_ENTRY /
 *   EXPIRED / INVALIDATED / TP1_HIT / TP2_HIT / TP3_HIT / STOP_LOSS_HIT
 *
 * Every transition carries a documented reason, e.g.
 *   "ENTRY NO LONGER VALID: price moved 0.8 ATR beyond the original trigger."
 */
import {
  type AppSettings,
  type EntryStatus,
  type PresetConfig,
  type Timeframe,
  TF_MS,
} from "@/lib/config";

export type ValidityInput = {
  direction: "LONG" | "SHORT";
  triggerPrice: number;
  entryZoneLow: number;
  entryZoneHigh: number;
  stopLoss: number;
  tp1: number;
  tp2: number;
  tp3: number;
  invalidationLevel: number | null;
  entryPrice: number | null;
  entryStatus: string;
  status: string;
  triggerType: "BREAKOUT" | "PULLBACK";
  entryTf: Timeframe;
  /** Confirmed timestamp of the signal (ms). */
  confirmedAtMs: number | null;
  detectedAtMs: number;
  atr: number;
};

export type ValidityEvaluation = {
  entryStatus: EntryStatus;
  entryDistancePct: number;
  entryDistanceAtr: number;
  tolerancePct: number;
  insideEntryZone: boolean;
  beyondTolerance: boolean;
  expired: boolean;
  structurallyInvalidated: boolean;
  triggered: boolean;
  tpHit: 0 | 1 | 2 | 3;
  slHit: boolean;
  ageBars: number;
  ageMs: number;
  reason: string;
  details: string[];
  /** Live price used for this evaluation. */
  currentPrice: number;
  riskPerUnit: number;
  currentRr: number;
  stale: boolean;
};

function safeNum(v: number | null | undefined): number {
  return typeof v === "number" && Number.isFinite(v) ? v : NaN;
}

/**
 * Core evaluation. Pure function: no I/O, so it is cheap enough to run for every
 * open signal on every live price update.
 */
export function evaluateEntryValidity(
  input: ValidityInput,
  livePrice: number | null,
  preset: PresetConfig,
  settings: AppSettings,
  opts: { structuralInvalidated?: boolean; now?: number; priceStale?: boolean } = {},
): ValidityEvaluation {
  const now = opts.now ?? Date.now();
  const trigger = safeNum(input.triggerPrice);
  const atr = safeNum(input.atr);
  const price = safeNum(livePrice);
  const dirSign = input.direction === "LONG" ? 1 : -1;

  const details: string[] = [];
  const tolerance = Number.isFinite(atr) && atr > 0 ? preset.entryToleranceAtr * atr : 0;
  const refPrice = Number.isFinite(price) ? price : trigger;
  const entryDistance = Math.abs(refPrice - trigger);
  const entryDistancePct = trigger > 0 ? (entryDistance / trigger) * 100 : NaN;
  const entryDistanceAtr = tolerance > 0 ? entryDistance / tolerance : NaN;
  const tolerancePct = trigger > 0 && tolerance > 0 ? (tolerance / trigger) * 100 : NaN;
  // "Inside the entry zone" means inside the RAW SMC zone (no tolerance padding).
  // This keeps the three pending states genuinely distinct:
  //   inside the raw zone        -> VALID_ENTRY
  //   within tolerance, outside  -> WAITING_FOR_ENTRY
  //   beyond tolerance           -> MISSED_ENTRY
  const insideEntryZone =
    refPrice >= Math.min(input.entryZoneLow, input.entryZoneHigh) &&
    refPrice <= Math.max(input.entryZoneLow, input.entryZoneHigh);
  const beyondTolerance = Number.isFinite(entryDistanceAtr) && entryDistanceAtr > 1;

  const step = TF_MS[input.entryTf];
  const confirmedMs = input.confirmedAtMs ?? input.detectedAtMs;
  const ageMs = Math.max(0, now - confirmedMs);
  const ageBars = Math.floor(ageMs / step);
  const expired = ageBars >= preset.expiryCandles;

  const riskPerUnit = Number.isFinite(input.stopLoss) && Number.isFinite(trigger) ? Math.abs(trigger - input.stopLoss) : NaN;
  const currentRr =
    Number.isFinite(riskPerUnit) && riskPerUnit > 0 && Number.isFinite(refPrice)
      ? (Math.abs(refPrice - trigger) * 0 + Math.abs(input.tp3 - trigger)) / riskPerUnit
      : NaN;

  // Live TP/SL state (price dependent, no indicators required)
  const slHit =
    Number.isFinite(input.stopLoss) &&
    (input.direction === "LONG" ? refPrice <= input.stopLoss : refPrice >= input.stopLoss);
  const tp1Hit =
    Number.isFinite(input.tp1) && (input.direction === "LONG" ? refPrice >= input.tp1 : refPrice <= input.tp1);
  const tp2Hit =
    Number.isFinite(input.tp2) && (input.direction === "LONG" ? refPrice >= input.tp2 : refPrice <= input.tp2);
  const tp3Hit =
    Number.isFinite(input.tp3) && (input.direction === "LONG" ? refPrice >= input.tp3 : refPrice <= input.tp3);
  const tpHit: 0 | 1 | 2 | 3 = tp3Hit ? 3 : tp2Hit ? 2 : tp1Hit ? 1 : 0;

  // Trigger confirmation for breakout entries uses the LIVE price crossing the level.
  const triggered =
    input.triggerType === "BREAKOUT"
      ? input.direction === "LONG"
        ? refPrice >= trigger
        : refPrice <= trigger
      : insideEntryZone;

  const structurallyInvalidated = Boolean(opts.structuralInvalidated);
  const priceStale = Boolean(opts.priceStale);

  let reason = "";
  let status: EntryStatus;

  // Terminal states are sticky: an expired signal must never become VALID merely
  // because price returns to the old trigger.
  const terminal: EntryStatus[] = ["MISSED_ENTRY", "EXPIRED", "INVALIDATED", "STOP_LOSS_HIT", "TP3_HIT"];
  const alreadyTerminal = terminal.includes(input.entryStatus as EntryStatus);

  if (alreadyTerminal) {
    status = input.entryStatus as EntryStatus;
    reason = `Terminal status retained (${status}). A signal never re-enters VALID after reaching a terminal state.`;
  } else if (tp3Hit) {
    status = "TP3_HIT";
    reason = "TP3 reached before the stop loss.";
  } else if (slHit) {
    status = "STOP_LOSS_HIT";
    reason = `Stop loss ${input.stopLoss} reached.`;
  } else if (tp2Hit) {
    status = "TP2_HIT";
    reason = "TP2 reached; TP1 was hit earlier.";
  } else if (tp1Hit) {
    status = "TP1_HIT";
    reason = "TP1 reached before the stop loss.";
  } else if (structurallyInvalidated) {
    status = "INVALIDATED";
    reason = "INVALIDATED: the original SMC market structure no longer supports this direction.";
  } else if (expired) {
    status = "EXPIRED";
    reason = `EXPIRED: signal exceeded the ${preset.expiryCandles}-candle validity window for the ${preset.name} preset (${ageBars} ${input.entryTf} candles since confirmation).`;
  } else if (beyondTolerance) {
    status = "MISSED_ENTRY";
    reason = `ENTRY NO LONGER VALID: price moved ${entryDistanceAtr.toFixed(2)} ATR beyond the original trigger (${entryDistancePct.toFixed(3)}% vs a ${(tolerancePct || 0).toFixed(3)}% tolerance).`;
  } else if (triggered) {
    status = "TRIGGERED";
    reason = `TRIGGERED: ${input.triggerType.toLowerCase()} condition confirmed at ${refPrice.toFixed(6)}.`;
  } else if (insideEntryZone) {
    status = "VALID_ENTRY";
    reason = `VALID ENTRY: price is inside the acceptable entry zone (distance ${entryDistancePct.toFixed(3)}% = ${Number.isFinite(entryDistanceAtr) ? entryDistanceAtr.toFixed(2) : "n/a"} ATR of the ${(tolerancePct || 0).toFixed(3)}% tolerance).`;
  } else {
    status = "WAITING_FOR_ENTRY";
    reason = `WAITING FOR ENTRY: valid setup detected but price has not reached the trigger (distance ${entryDistancePct.toFixed(3)}%).`;
  }

  if (priceStale) details.push("Live price is stale — validity was computed from the last known price.");
  if (Number.isFinite(entryDistanceAtr)) details.push(`Entry distance: ${entryDistancePct.toFixed(3)}% (${entryDistanceAtr.toFixed(2)} × tolerance of ${preset.entryToleranceAtr} ATR).`);
  else details.push(`Entry distance: ${entryDistancePct.toFixed(3)}% (ATR unavailable, tolerance not ATR-normalised).`);
  details.push(`Signal age: ${ageBars} ${input.entryTf} candles (expiry ${preset.expiryCandles}).`);
  details.push(`Risk per unit: ${Number.isFinite(riskPerUnit) ? riskPerUnit.toPrecision(6) : "n/a"} · TP3 reward ${Number.isFinite(currentRr) ? `${currentRr.toFixed(2)}R` : "n/a"}.`);

  return {
    entryStatus: status,
    entryDistancePct,
    entryDistanceAtr,
    tolerancePct,
    insideEntryZone,
    beyondTolerance,
    expired,
    structurallyInvalidated,
    triggered,
    tpHit,
    slHit,
    ageBars,
    ageMs,
    reason,
    details,
    currentPrice: refPrice,
    riskPerUnit,
    currentRr,
    stale: priceStale,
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
    case "STOP_LOSS_HIT":
      return { text: "STOP LOSS HIT", tone: "bear" };
    default:
      return { text: s.replace(/_/g, " "), tone: "neutral" };
  }
}
