/**
 * Trade plan and lifecycle. The live monitor and the backtest both advance a trade
 * through `stepTrade`, so a live result and a replayed result mean the same thing.
 *
 *  pending -> price trades inside the entry zone               -> open
 *          -> the stop level trades first                      -> INVALIDATED
 *          -> TP1 trades first                                 -> MISSED_ENTRY
 *          -> the entry window runs out                        -> EXPIRED
 *  open    -> 50% off at TP1, stop moves to the fill price, 25% at TP2, 25% at TP3
 *
 * When one candle touches both the stop and a target, the stop counts first.
 */
import type { AppSettings, Direction, EntryStatus } from "@/lib/config";

export const EXIT_FRACTIONS = [0.5, 0.25, 0.25] as const;

export type TradePlan = {
  direction: Direction;
  entry: number;
  zoneLow: number;
  zoneHigh: number;
  stop: number;
  tp: [number, number, number];
  /** Close time of the signal candle. */
  confirmedMs: number;
  /** No fill at or after this time. */
  entryExpiresMs: number;
  /** An open trade is closed at market after this long. */
  maxHoldMs: number;
};

export type TradeState = {
  phase: "PENDING" | "OPEN" | "CLOSED";
  status: EntryStatus;
  fill: number | null;
  filledMs: number | null;
  tpHit: 0 | 1 | 2 | 3;
  exit: number | null;
  closedMs: number | null;
  /** Best and worst excursion while open, in R. */
  mfe: number;
  mae: number;
  /** Net R after costs; null until closed with a fill. */
  r: number | null;
  /** A candle touched both the stop and the next target. */
  ambiguous: boolean;
};

export type PriceBar = { openMs: number; closeMs: number; open: number; high: number; low: number; close: number };

/** Round-trip cost in percent of the entry price: two fees, two slippages, a funding reserve. */
export function roundTripCostPct(s: AppSettings): number {
  return 2 * (s.feeRatePct + s.slippagePct) + s.fundingReservePct;
}

/** Reward to risk of one target after costs. */
export function netRiskReward(entry: number, stop: number, target: number, costPct: number): number {
  const cost = (entry * costPct) / 100;
  const risk = Math.abs(entry - stop);
  return risk > 0 ? (Math.abs(target - entry) - cost) / (risk + cost) : 0;
}

export function newTrade(): TradeState {
  return {
    phase: "PENDING", status: "WAITING_FOR_ENTRY", fill: null, filledMs: null, tpHit: 0,
    exit: null, closedMs: null, mfe: 0, mae: 0, r: null, ambiguous: false,
  };
}

/** Net R of a trade that took `tpHit` targets and sold the rest at `exit`. */
export function blendedR(plan: TradePlan, fill: number, tpHit: number, exit: number, costPct: number): number {
  const risk = Math.abs(fill - plan.stop);
  if (!(risk > 0)) return 0;
  const sign = plan.direction === "LONG" ? 1 : -1;
  const rAt = (px: number) => (sign * (px - fill)) / risk;
  let left = 1;
  let r = 0;
  for (let k = 0; k < tpHit; k++) {
    r += EXIT_FRACTIONS[k] * rAt(plan.tp[k]);
    left -= EXIT_FRACTIONS[k];
  }
  return r + left * rAt(exit) - (fill * costPct) / 100 / risk;
}

/** Advances a trade by one bar. A live tick is a bar with open = high = low = close. */
export function stepTrade(plan: TradePlan, prev: TradeState, bar: PriceBar, costPct: number): TradeState {
  if (prev.phase === "CLOSED") return prev;
  const st: TradeState = { ...prev };
  const long = plan.direction === "LONG";
  const sign = long ? 1 : -1;
  // `worst` and `best` are the candle extremes against and in favour of the trade.
  const worst = long ? bar.low : bar.high;
  const best = long ? bar.high : bar.low;
  const beyond = (px: number, level: number) => sign * (px - level) >= 0;
  const through = (px: number, level: number) => sign * (px - level) <= 0;
  const close = (status: EntryStatus, exit: number | null, ms: number) => {
    st.phase = "CLOSED";
    st.status = status;
    st.exit = exit;
    st.closedMs = ms;
    if (st.fill !== null && exit !== null) st.r = blendedR(plan, st.fill, st.tpHit, exit, costPct);
    return st;
  };

  let targetsCount = true;
  if (st.phase === "PENDING") {
    if (bar.openMs >= plan.entryExpiresMs) return close("EXPIRED", null, bar.openMs);
    if (through(bar.open, plan.stop)) return close("INVALIDATED", null, bar.openMs);
    if (beyond(bar.open, plan.tp[0])) return close("MISSED_ENTRY", null, bar.openMs);
    const inside = bar.open >= plan.zoneLow && bar.open <= plan.zoneHigh;
    const touches = bar.low <= plan.zoneHigh && bar.high >= plan.zoneLow;
    if (!inside && !touches) {
      if (through(worst, plan.stop)) return close("INVALIDATED", null, bar.closeMs);
      if (beyond(best, plan.tp[0])) return close("MISSED_ENTRY", null, bar.closeMs);
      return st;
    }
    st.phase = "OPEN";
    st.status = "ACTIVE";
    st.fill = inside ? bar.open : bar.open > plan.zoneHigh ? plan.zoneHigh : plan.zoneLow;
    st.filledMs = inside ? bar.openMs : bar.closeMs;
    // Filled part-way through the candle: its high may predate the fill, so targets
    // wait for the next candle while the stop still counts.
    targetsCount = inside;
  } else if (bar.openMs - (st.filledMs ?? plan.confirmedMs) >= plan.maxHoldMs) {
    return close("CLOSED_TIME", bar.open, bar.openMs);
  }

  const fill = st.fill as number;
  const risk = Math.abs(fill - plan.stop) || Number.EPSILON;
  const stop = st.tpHit > 0 ? fill : plan.stop;
  st.mae = Math.min(st.mae, (sign * (worst - fill)) / risk);
  if (through(worst, stop)) {
    if (targetsCount && beyond(best, plan.tp[st.tpHit as 0 | 1 | 2])) st.ambiguous = true;
    // A gap through the stop fills at the open, not at the stop price.
    const exit = through(bar.open, stop) ? bar.open : stop;
    return close(st.tpHit > 0 ? "CLOSED_BE" : "STOP_LOSS_HIT", exit, bar.closeMs);
  }
  if (!targetsCount) return st;
  st.mfe = Math.max(st.mfe, (sign * (best - fill)) / risk);
  const before = st.tpHit;
  while (st.tpHit < 3 && beyond(best, plan.tp[st.tpHit as 0 | 1 | 2])) st.tpHit = (st.tpHit + 1) as TradeState["tpHit"];
  if (st.tpHit === 3) return close("TP3_HIT", plan.tp[2], bar.closeMs);
  if (st.tpHit > before) {
    st.status = st.tpHit === 2 ? "TP2_HIT" : "TP1_HIT";
    // Closing back through the fill means the breakeven stop traded after TP1.
    if (through(bar.close, fill)) return close("CLOSED_BE", fill, bar.closeMs);
  }
  return st;
}
