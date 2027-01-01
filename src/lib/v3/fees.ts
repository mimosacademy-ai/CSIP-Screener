/**
 * Venue-, instrument- and tier-aware fee model (V3 P0 §3.1).
 *
 * A resting limit is NOT automatically a maker order: marketability, stop
 * trigger type and reduce-only exits are classified explicitly. When tier or
 * classification is unknown, the conservative taker rate is used (or the quote
 * is rejected when `rejectUnknown` is enabled).
 */
import { finite, type ExchangeId } from "./types";

export type OrderClassification =
  | "PASSIVE_RESTING_LIMIT"
  | "MARKETABLE_LIMIT"
  | "MARKET"
  | "STOP_MARKET"
  | "STOP_LIMIT"
  | "REDUCE_ONLY_EXIT";

export type FeeTier = {
  tierId: string;
  makerPct: number;
  takerPct: number;
  feeCurrency?: string;
  effectiveDateMs?: number;
  source: string;
  /** Optional instrument-specific overrides keyed by canonical symbol. */
  byInstrument?: Record<string, { makerPct: number; takerPct: number }>;
};

export type VenueFeeSchedule = {
  exchange: ExchangeId;
  defaultTier: FeeTier;
  tiers?: Record<string, FeeTier>;
  accountTierId?: string;
  accountOverrides?: Partial<Record<OrderClassification, number>>;
};

export type FeeQuote = {
  classification: OrderClassification;
  ratePct: number;
  feeCurrency: string;
  exchange: ExchangeId;
  instrumentId: string;
  tierId: string;
  effectiveDateMs: number | null;
  source: string;
  /** ACTUAL when based on a known tier and classification; CONSERVATIVE_TAKER otherwise. */
  provenance: "ACTUAL" | "CONSERVATIVE_TAKER" | "REJECTED";
  reason?: string;
};

/** True when the classification is a liquidity-taking order. */
export function isTakerOrder(c: OrderClassification): boolean {
  return c === "MARKET" || c === "MARKETABLE_LIMIT" || c === "STOP_MARKET" || c === "STOP_LIMIT";
}

export function classifyOrder(args: {
  rawType: "LIMIT" | "MARKET" | "STOP_MARKET" | "STOP_LIMIT";
  /** True when a limit would immediately cross the spread at submission. */
  crossesSpread?: boolean;
  /** True when the order is a stop trigger. */
  stopTriggered?: boolean;
  reduceOnly?: boolean;
}): { classification: OrderClassification; reason: string } {
  if (args.reduceOnly && args.rawType === "MARKET") {
    return { classification: "REDUCE_ONLY_EXIT", reason: "Reduce-only market exit" };
  }
  if (args.rawType === "STOP_MARKET" || args.rawType === "STOP_LIMIT") {
    // A stop-limit resting beyond the spread is still classified conservatively
    // as a stop order (stop triggers are liquidity-taking in stress).
    const c = args.rawType === "STOP_MARKET" || args.crossesSpread ? "STOP_MARKET" : "STOP_LIMIT";
    return { classification: c, reason: "Stop-triggered order: maker status not guaranteed" };
  }
  if (args.rawType === "MARKET") return { classification: "MARKET", reason: "Market order always takes liquidity" };
  if (args.crossesSpread) return { classification: "MARKETABLE_LIMIT", reason: "Limit crosses the spread and executes as taker" };
  return { classification: "PASSIVE_RESTING_LIMIT", reason: "Non-crossing resting limit" };
}

/**
 * Resolve the fee rate. Missing tier, missing instrument override or ambiguous
 * classification degrade to the conservative taker rate — never the maker rate.
 */
export function feeFor(
  schedule: VenueFeeSchedule | undefined,
  args: {
    exchange: ExchangeId;
    instrumentId: string;
    classification: OrderClassification;
    tierId?: string | null;
    rejectUnknown?: boolean;
  },
): FeeQuote {
  const base = {
    classification: args.classification,
    exchange: args.exchange,
    instrumentId: args.instrumentId,
  };
  if (!schedule || schedule.exchange !== args.exchange) {
    if (args.rejectUnknown) {
      return { ...base, ratePct: Number.NaN, feeCurrency: "UNKNOWN", tierId: "UNKNOWN", effectiveDateMs: null, source: "NONE", provenance: "REJECTED", reason: "No fee schedule for venue" };
    }
    return {
      ...base, ratePct: 0.1, feeCurrency: "USDT", tierId: "UNKNOWN", effectiveDateMs: null,
      source: "CONSERVATIVE_FALLBACK", provenance: "CONSERVATIVE_TAKER",
      reason: "No venue fee schedule; conservative 0.10% taker assumption",
    };
  }
  const resolvedTierId = args.tierId ?? schedule.accountTierId;
  const resolvedTier = resolvedTierId ? schedule.tiers?.[resolvedTierId] : undefined;
  const tier = resolvedTier ?? schedule.defaultTier;
  const instrument = tier.byInstrument?.[args.instrumentId];
  const override = schedule.accountOverrides?.[args.classification];
  if (args.tierId && !schedule.tiers?.[args.tierId] && args.rejectUnknown) {
    return { ...base, ratePct: Number.NaN, feeCurrency: "UNKNOWN", tierId: args.tierId, effectiveDateMs: null, source: tier.source, provenance: "REJECTED", reason: "Requested fee tier is not in the venue schedule" };
  }
  // A public/default schedule is not proof of the user's account tier. Use
  // the taker rate for every classification until an explicit tier resolves.
  const conservative = !resolvedTier;
  const ownRate = override ?? (conservative
    ? Math.max(tier.takerPct, instrument?.takerPct ?? 0)
    : instrument
      ? isTakerOrder(args.classification) ? instrument.takerPct : instrument.makerPct
      : isTakerOrder(args.classification) ? tier.takerPct : tier.makerPct);
  const ratePct = finite(ownRate) && ownRate! >= 0 ? ownRate! : Math.max(tier.takerPct, 0.1);
  return {
    ...base,
    ratePct,
    feeCurrency: tier.feeCurrency ?? "USDT",
    tierId: conservative ? "UNKNOWN" : tier.tierId,
    effectiveDateMs: tier.effectiveDateMs ?? null,
    source: tier.source,
    provenance: conservative ? "CONSERVATIVE_TAKER" : "ACTUAL",
    ...(conservative ? { reason: "Account tier unknown; conservative taker rate applied" } : {}),
  };
}

/** Conservative default schedule when venue-specific schedules are not loaded. */
export function fallbackSchedule(exchange: ExchangeId, takerPct = 0.06, makerPct = 0.02): VenueFeeSchedule {
  return {
    exchange,
    defaultTier: {
      tierId: "FALLBACK", makerPct, takerPct, feeCurrency: "USDT",
      source: "FALLBACK_ASSUMPTION",
    },
  };
}
