/**
 * The one reading of each indicator's side, the same one the strategy's conditions use.
 * A count of loosely related votes used to be stored as "direction" and could say
 * BULLISH next to a condition met for a short.
 */
export type IndicatorSide = "BULLISH" | "BEARISH" | "NEUTRAL";

export const sideFrom = (v: number): IndicatorSide => (v > 0 ? "BULLISH" : v < 0 ? "BEARISH" : "NEUTRAL");

const n = (v: unknown) => (typeof v === "number" ? v : NaN);

/** Corrects the direction in a stored reading, from the values stored beside it. */
export function withSide<T>(name: string, reading: T): T {
  if (typeof reading !== "object" || reading === null || !("direction" in reading)) return reading;
  const r = reading as Record<string, unknown>;
  const v =
    name === "macd" ? n(r.macd) - n(r.signal)
    : name === "vumanchu_wavetrend" || name === "vuManChu" ? n(r.wt1) - n(r.wt2)
    : name === "asi10" || name === "asi" ? n(r.side)
    : name === "ultimate_smc" || name === "smc" ? n(r.marketTrend)
    : NaN;
  return Number.isNaN(v) ? reading : { ...reading, direction: sideFrom(v) };
}
