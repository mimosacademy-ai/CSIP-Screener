/** Eight-hour perpetual-funding settlement accounting. All times are UTC epoch milliseconds. */
import type { Direction } from "@/lib/config";

export const FUNDING_INTERVAL_MS = 8 * 60 * 60 * 1000;

export type FundingEvent = {
  /** Exchange settlement time, in milliseconds since epoch. */
  fundingTimeMs: number;
  /** Signed rate as a fraction for this settlement; positive means longs pay. */
  rate: number;
  symbol?: string;
  exchange?: string;
};

export type FundingCostOptions = {
  /** Conservative estimated cost per missing settlement, in percent of notional. */
  missingWindowPct?: number;
  /** Explicit name for the per-settlement estimate used by execution settings. */
  missingFundingWindowPct?: number;
  /** Legacy whole-trade reserve when no history was supplied at all. */
  fallbackPct?: number;
  /** Explicit name for the legacy reserve used by AppSettings. */
  fundingReservePct?: number;
};

export type FundingCostDetails = {
  /** Positive is a cost; negative is a rebate. */
  costPct: number;
  knownWindows: number;
  estimatedWindows: number;
  expectedWindows: number;
  /** True only when every expected settlement has one unambiguous observed rate. */
  complete: boolean;
  source: "HISTORICAL" | "HYBRID" | "ESTIMATED";
};

export const fundingWindowStart = (ms: number): number =>
  Math.floor(ms / FUNDING_INTERVAL_MS) * FUNDING_INTERVAL_MS;
export const fundingWindowEnd = (ms: number): number => fundingWindowStart(ms) + FUNDING_INTERVAL_MS;

/**
 * Settlement boundaries in (fromMs, toMs). The interval is deliberately
 * half-open: a position entered exactly at settlement is open after that
 * settlement, and one closed exactly at settlement is closed before it.
 */
export function fundingWindowsBetween(fromMs: number, toMs: number): number[] {
  if (!Number.isFinite(fromMs) || !Number.isFinite(toMs) || !(toMs > fromMs)) return [];
  const first = fundingWindowStart(fromMs) + FUNDING_INTERVAL_MS;
  const out: number[] = [];
  for (let at = first; at < toMs; at += FUNDING_INTERVAL_MS) out.push(at);
  return out;
}

/** Put provider records on the exchange's UTC settlement grid. */
export function fundingSettlementTime(ms: number): number {
  if (!Number.isFinite(ms)) return Number.NaN;
  return ms % FUNDING_INTERVAL_MS === 0 ? ms : fundingWindowEnd(ms);
}

/** Trader PnL in quote currency. Positive is a rebate; negative is a payment. */
export function fundingCashflow(direction: Direction, notional: number, rate: number): number {
  const sign = direction === "LONG" ? 1 : -1;
  return -sign * notional * rate;
}

const nonnegativeOption = (value: number | undefined, name: string): number | undefined => {
  if (value === undefined) return undefined;
  if (!Number.isFinite(value) || value < 0) throw new Error(`${name} must be a finite non-negative percentage`);
  return value;
};

/**
 * Detailed funding cost for a position. Known rates are signed; an estimated
 * missing window is a positive conservative cost for either direction. A
 * partial history without a per-window estimate is refused rather than being
 * silently treated as zero cost.
 */
export function fundingCostDetails(
  direction: Direction,
  events: readonly FundingEvent[],
  fromMs: number,
  toMs: number,
  options: FundingCostOptions = {},
): FundingCostDetails {
  const windows = fundingWindowsBetween(fromMs, toMs);
  const expectedWindows = windows.length;
  if (!expectedWindows) return { costPct: 0, knownWindows: 0, estimatedWindows: 0, expectedWindows: 0, complete: true, source: "HISTORICAL" };
  const fallbackPct = nonnegativeOption(options.fallbackPct ?? options.fundingReservePct, "fundingReservePct");
  const missingWindowPct = nonnegativeOption(options.missingFundingWindowPct ?? options.missingWindowPct, "missingFundingWindowPct");
  const sign = direction === "LONG" ? 1 : -1;
  const bySettlement = new Map<number, number>();
  const conflicting = new Set<number>();
  for (const event of events) {
    if (!Number.isFinite(event.fundingTimeMs) || !Number.isFinite(event.rate)) continue;
    const settlement = fundingSettlementTime(event.fundingTimeMs);
    if (settlement <= fromMs || settlement >= toMs || conflicting.has(settlement)) continue;
    const previous = bySettlement.get(settlement);
    if (previous !== undefined && previous !== event.rate) {
      // Conflicting records are unknown, not a reason to choose one silently.
      bySettlement.delete(settlement);
      conflicting.add(settlement);
    } else {
      bySettlement.set(settlement, event.rate);
    }
  }

  let knownCost = 0;
  let known = 0;
  for (const settlement of windows) {
    if (conflicting.has(settlement)) continue;
    const rate = bySettlement.get(settlement);
    if (rate === undefined) continue;
    // fundingCashflow = -sign * notional * rate; cost is the opposite sign.
    knownCost += sign * rate * 100;
    known++;
  }
  const missing = Math.max(0, expectedWindows - known);
  const source: FundingCostDetails["source"] = known > 0 && missing > 0
    ? "HYBRID"
    : known > 0 ? "HISTORICAL" : "ESTIMATED";

  if (known === 0) {
    // A per-window estimate is the hybrid default when it is supplied. The
    // legacy whole-trade reserve remains available for older callers that only
    // provide fallbackPct; it must not hide additional missing settlements.
    if (missingWindowPct !== undefined) {
      if (!(missingWindowPct > 0)) throw new Error("missingFundingWindowPct must be greater than zero when settlements are missing");
      return { costPct: expectedWindows * missingWindowPct, knownWindows: 0, estimatedWindows: expectedWindows, expectedWindows, complete: false, source: "ESTIMATED" };
    }
    if (fallbackPct !== undefined) {
      if (!(fallbackPct > 0)) throw new Error("fundingReservePct must be greater than zero when settlements are missing");
      return { costPct: fallbackPct, knownWindows: 0, estimatedWindows: expectedWindows, expectedWindows, complete: false, source: "ESTIMATED" };
    }
    throw new Error("Funding history has no observed settlements and no estimate was supplied");
  }
  if (missing > 0) {
    if (missingWindowPct === undefined) {
      throw new Error("Partial funding history requires missingWindowPct; refusing to charge zero for missing settlements");
    }
    if (!(missingWindowPct > 0)) throw new Error("missingFundingWindowPct must be greater than zero when settlements are missing");
  }
  const estimate = missing * (missingWindowPct ?? 0);
  return {
    costPct: knownCost + estimate,
    knownWindows: known,
    estimatedWindows: missing,
    expectedWindows,
    complete: missing === 0,
    source,
  };
}

export type FundingMode = "HYBRID" | "HISTORICAL" | "ESTIMATED";

/** Apply the provenance contract of one replay funding mode. */
export function fundingCostForMode(
  direction: Direction,
  events: readonly FundingEvent[],
  fromMs: number,
  toMs: number,
  options: FundingCostOptions & { mode?: FundingMode } = {},
): FundingCostDetails {
  const mode = options.mode ?? "HYBRID";
  if (mode === "ESTIMATED") {
    // Estimated-only mode deliberately retains the old whole-trade reserve when
    // it was supplied. A per-window setting is used only when no reserve exists.
    const fallbackPct = options.fallbackPct ?? options.fundingReservePct;
    const missingFundingWindowPct = fallbackPct === undefined
      ? options.missingFundingWindowPct ?? options.missingWindowPct
      : undefined;
    return fundingCostDetails(direction, [], fromMs, toMs, { fallbackPct, missingFundingWindowPct });
  }
  if (mode === "HISTORICAL") {
    // Do not let a fallback option turn a historical-only request into an estimate.
    return fundingCostDetails(direction, events, fromMs, toMs);
  }
  if (mode !== "HYBRID") throw new Error(`Unknown funding mode: ${String(mode)}`);
  const missingFundingWindowPct = options.missingFundingWindowPct ?? options.missingWindowPct ?? options.fallbackPct ?? options.fundingReservePct;
  return fundingCostDetails(direction, events, fromMs, toMs, { ...options, missingFundingWindowPct });
}

/** Funding cost as a percentage of entry notional. Positive is a cost and negative is a rebate. */
export function fundingCostPct(
  direction: Direction,
  events: readonly FundingEvent[],
  fromMs: number,
  toMs: number,
  options: FundingCostOptions = {},
): number {
  return fundingCostDetails(direction, events, fromMs, toMs, options).costPct;
}

/** Events that can affect a position opened at `fromMs` and closed at `toMs`. */
export function fundingEventsForTrade(
  events: readonly FundingEvent[],
  fromMs: number,
  toMs: number,
): FundingEvent[] {
  return events.filter((event) => {
    const settlement = fundingSettlementTime(event.fundingTimeMs);
    return settlement > fromMs && settlement < toMs;
  });
}
