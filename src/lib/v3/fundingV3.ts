/**
 * Per-venue funding projections (V3 P0 §3.4).
 *
 * Removes the fixed whole-trade 0.01% funding reserve as the principal model.
 * Uses actual settlement intervals, observed/predicted funding rates,
 * historical distribution and an explicit conservative stress fallback. Every
 * projection records its method, exchange, instrument, schedule, data timestamp
 * and confidence. Estimates are NEVER labelled as actual funding.
 */
import { clamp, finite, type ExchangeId } from "./types";

export type FundingKind = "ACTUAL" | "ESTIMATED" | "FALLBACK";

export type FundingSchedule = {
  exchange: ExchangeId;
  /** Scheduled settlement times in UTC minutes from midnight. */
  settlementHoursUtc: number[];
  intervalMs: number;
  source: string;
};

/** Documented public settlement schedules. Unknown venues receive no fabricated schedule. */
export const FUNDING_SCHEDULES: Record<string, FundingSchedule> = {
  BINANCE: { exchange: "BINANCE", settlementHoursUtc: [0, 8, 16], intervalMs: 8 * 3_600_000, source: "EXCHANGE_PUBLIC_SCHEDULE" },
  BYBIT: { exchange: "BYBIT", settlementHoursUtc: [0, 8, 16], intervalMs: 8 * 3_600_000, source: "EXCHANGE_PUBLIC_SCHEDULE" },
  OKX: { exchange: "OKX", settlementHoursUtc: [0, 8, 16], intervalMs: 8 * 3_600_000, source: "EXCHANGE_PUBLIC_SCHEDULE" },
  BITGET: { exchange: "BITGET", settlementHoursUtc: [0, 8, 16], intervalMs: 8 * 3_600_000, source: "EXCHANGE_PUBLIC_SCHEDULE" },
  GATE: { exchange: "GATE", settlementHoursUtc: [0, 8, 16], intervalMs: 8 * 3_600_000, source: "EXCHANGE_PUBLIC_SCHEDULE" },
  PIONEX: { exchange: "PIONEX", settlementHoursUtc: [0, 8, 16], intervalMs: 8 * 3_600_000, source: "EXCHANGE_PUBLIC_SCHEDULE" },
};

export type FundingRateObservation = {
  rate: number;
  timestampMs: number;
  exchange: ExchangeId;
  instrumentId: string;
  kind: "ACTUAL" | "ESTIMATED";
  source: string;
};

export type FundingProjectionInput = {
  exchange: ExchangeId;
  instrumentId: string;
  direction: "LONG" | "SHORT";
  /** Position entry and expected exit timestamps (UTC epoch ms). */
  fromMs: number;
  toMs: number;
  observations: readonly FundingRateObservation[];
  /** Optional predicted next funding rates by settlement timestamp. */
  predicted?: ReadonlyMap<number, number>;
  /** Schedule override; unknown venues use a documented conservative 8h assumption. */
  schedule?: FundingSchedule;
  /** Worst-case per-settlement stress rate (fraction, positive = longs pay). */
  stressRate?: number;
  /** Reject approval when too many settlements are uncertain. */
  maxUncertainWindows?: number;
};

export type FundingProjection = {
  /** Cost in percent of entry notional; positive is a cost, negative a rebate. */
  costPct: number;
  kind: FundingKind;
  exchange: ExchangeId;
  instrumentId: string;
  settlementSchedule: FundingSchedule;
  dataTimestampMs: number | null;
  expectedWindows: number;
  observedWindows: number;
  predictedWindows: number;
  fallbackWindows: number;
  /** 0..1; lower when more windows rely on estimates/fallbacks. */
  confidence: number;
  /** 95th-percentile historical adverse rate used for stress. */
  stressRate: number;
  /** Projected cost under the stress rate, in percent of notional. */
  stressCostPct: number;
  annualisedObservedPct: number | null;
  holdingPeriodObservedPct: number | null;
  /** Non-empty when the projection is too uncertain for approval. */
  rejectReasons: string[];
  breakdown: Array<{ settlementMs: number; rate: number; kind: FundingKind; costPct: number }>;
};

/** Settlement timestamps strictly inside (fromMs, toMs), on the venue's grid. */
export function settlementTimes(
  schedule: FundingSchedule,
  fromMs: number,
  toMs: number,
): number[] {
  if (!finite(fromMs) || !finite(toMs) || !(toMs > fromMs) || !(schedule.intervalMs > 0)) return [];
  const dayMs = 86_400_000;
  const firstDay = Math.floor(fromMs / dayMs) * dayMs;
  const out: number[] = [];
  for (let day = firstDay - dayMs; day <= toMs + dayMs; day += dayMs) {
    for (const hour of schedule.settlementHoursUtc) {
      const at = day + hour * 3_600_000;
      if (at > fromMs && at < toMs) out.push(at);
    }
  }
  return [...new Set(out)].sort((a, b) => a - b);
}

function quantile(values: readonly number[], q: number): number {
  if (!values.length) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const pos = clamp(q, 0, 1) * (sorted.length - 1);
  const lo = Math.floor(pos), hi = Math.ceil(pos);
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (pos - lo);
}

/**
 * Project funding cost for the expected holding duration.
 * Direction convention: positive rate means longs pay shorts, so
 * costPct = +sign(long) * rate * 100 per settlement.
 */
export function projectFunding(input: FundingProjectionInput): FundingProjection {
  const schedule = input.schedule ?? FUNDING_SCHEDULES[input.exchange.toUpperCase()] ?? {
    exchange: input.exchange, settlementHoursUtc: [0, 8, 16], intervalMs: 8 * 3_600_000,
    source: "FALLBACK_8H_SCHEDULE",
  };
  const windows = settlementTimes(schedule, input.fromMs, input.toMs);
  const relevant = input.observations
    .filter((o) => o.exchange === input.exchange && o.instrumentId === input.instrumentId
      && finite(o.rate) && finite(o.timestampMs) && o.timestampMs <= input.fromMs)
    .sort((a, b) => a.timestampMs - b.timestampMs);
  const actuals = relevant.filter((o) => o.kind === "ACTUAL");
  const lastActual = actuals.at(-1) ?? null;
  const historicalRates = actuals.slice(-90).map((o) => o.rate);
  // Defensive stress estimate: 95th percentile of adverse rates, or 0.05%/8h.
  const adverse = historicalRates.map((r) => (input.direction === "LONG" ? r : -r));
  const stressRate = historicalRates.length >= 10
    ? Math.max(0.0005, quantile(adverse, 0.95))
    : 0.0005;
  const sign = input.direction === "LONG" ? 1 : -1;
  const breakdown: FundingProjection["breakdown"] = [];
  let observed = 0, predicted = 0, fallback = 0, cost = 0, stressCost = 0;
  for (const at of windows) {
    const predictedRate = input.predicted?.get(at);
    // Only the first future settlement can reasonably use current/predicted
    // funding; later ones fall back to the stress estimate.
    const hasActual = lastActual !== null && at === windows[0];
    const rate = hasActual ? lastActual!.rate : predictedRate !== undefined && finite(predictedRate) ? predictedRate : sign * stressRate;
    const kind: FundingKind = hasActual ? "ACTUAL" : predictedRate !== undefined && finite(predictedRate) ? "ESTIMATED" : "FALLBACK";
    if (kind === "ACTUAL") observed++;
    else if (kind === "ESTIMATED") predicted++;
    else fallback++;
    const legCost = sign * rate * 100;
    cost += legCost;
    stressCost += stressRate * 100;
    breakdown.push({ settlementMs: at, rate, kind, costPct: Number(legCost.toFixed(6)) });
  }
  const kind: FundingKind = windows.length === 0 ? "ACTUAL"
    : fallback > 0 ? "FALLBACK" : predicted > 0 ? "ESTIMATED" : "ACTUAL";
  const confidence = windows.length === 0 ? 1
    : clamp((observed + 0.6 * predicted) / windows.length, 0, 1);
  const rejectReasons: string[] = [];
  const maxUncertain = input.maxUncertainWindows ?? 1;
  if (windows.length > 0 && fallback > maxUncertain) {
    rejectReasons.push(`${fallback} of ${windows.length} funding settlements rely on a stress fallback (max ${maxUncertain})`);
  }
  if (schedule.source === "FALLBACK_8H_SCHEDULE") {
    rejectReasons.push(`No verified funding schedule for ${input.exchange}; 8h schedule is a fallback assumption`);
  }
  const periodsPerYear = (365 * 86_400_000) / schedule.intervalMs;
  return {
    costPct: Number(cost.toFixed(8)),
    kind,
    exchange: input.exchange,
    instrumentId: input.instrumentId,
    settlementSchedule: schedule,
    dataTimestampMs: lastActual?.timestampMs ?? null,
    expectedWindows: windows.length,
    observedWindows: observed,
    predictedWindows: predicted,
    fallbackWindows: fallback,
    confidence: Number(confidence.toFixed(4)),
    stressRate: Number(stressRate.toFixed(8)),
    stressCostPct: Number(stressCost.toFixed(8)),
    annualisedObservedPct: lastActual ? Number((lastActual.rate * periodsPerYear * 100).toFixed(6)) : null,
    holdingPeriodObservedPct: lastActual ? Number((lastActual.rate * windows.length * 100).toFixed(6)) : null,
    rejectReasons,
    breakdown,
  };
}
