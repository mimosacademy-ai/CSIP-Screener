/**
 * Strict venue pinning and venue health alarms (V3 P0 §5.3–5.4).
 *
 * A signal or position is bound to one exact exchange + instrument + market
 * type. Failover may restore data availability for FUTURE scans, but it must
 * never rewrite the economics or identity of an existing signal or monitored
 * position. Nothing here contacts an exchange.
 */
import { DEFAULT_FRESHNESS, finite, type ExchangeId, type MarketType, type VenuePin } from "./types";

export type SourcedValue<T> = { value: T; exchange: ExchangeId; instrumentId: string; marketType: MarketType; observationMs: number | null; source: string };

export type VenueAlarm =
  | "PROVIDER_UNAVAILABLE"
  | "CIRCUIT_OPEN"
  | "STALE_CANDLE"
  | "STALE_ORDER_BOOK"
  | "STALE_FUNDING"
  | "CLOCK_SKEW"
  | "CROSS_SOURCE_SKEW"
  | "PRICE_DIVERGENCE"
  | "CONTRACT_MISMATCH"
  | "ABNORMAL_SPREAD"
  | "MISSING_MICROSTRUCTURE";

export type VenueHealthSnapshot = {
  exchange: ExchangeId;
  atMs: number;
  providerUnavailable: boolean;
  circuitOpen: boolean;
  lastSuccessMs: number | null;
  lastCandleMs: number | null;
  lastBookMs: number | null;
  lastFundingMs: number | null;
  clockSkewMs: number | null;
  maxCrossSourceSkewMs: number | null;
  spreadPct: number | null;
  missingFamilies: string[];
  alarms: VenueAlarm[];
  status: "HEALTHY" | "DEGRADED" | "UNHEALTHY";
};

/** Create an immutable venue pin for a signal/position. */
export function pinVenue(args: {
  exchange: ExchangeId;
  symbol: string;
  instrumentId?: string;
  marketType?: MarketType;
  quoteCurrency?: string;
  baseCurrency?: string;
  priceSource?: string;
  fundingSource?: string | null;
  basisSource?: string | null;
  orderBookSource?: string | null;
  signalCreatedAtMs: number;
}): VenuePin {
  if (!args.exchange || !args.symbol || !finite(args.signalCreatedAtMs)) {
    throw new Error("A venue pin requires an exchange, symbol and creation timestamp");
  }
  return {
    exchange: args.exchange,
    symbol: args.symbol,
    instrumentId: args.instrumentId ?? args.symbol,
    marketType: args.marketType ?? "PERPETUAL",
    quoteCurrency: args.quoteCurrency ?? "USDT",
    ...(args.baseCurrency ? { baseCurrency: args.baseCurrency } : {}),
    priceSource: args.priceSource ?? `${args.exchange}:${args.instrumentId ?? args.symbol}`,
    fundingSource: args.fundingSource ?? null,
    basisSource: args.basisSource ?? null,
    orderBookSource: args.orderBookSource ?? null,
    signalCreatedAtMs: args.signalCreatedAtMs,
  };
}

/** Exact identity match; never accept a different venue for an existing position. */
export function sameVenue(a: VenuePin, b: VenuePin): boolean {
  return a.exchange === b.exchange
    && a.symbol === b.symbol
    && a.instrumentId === b.instrumentId
    && a.marketType === b.marketType
    && a.quoteCurrency === b.quoteCurrency;
}

export function assertSameVenue(pin: VenuePin, observed: VenuePin, context = "monitoring"): void {
  if (!sameVenue(pin, observed)) {
    throw new Error(
      `Venue contamination blocked in ${context}: pinned ${pin.exchange}/${pin.instrumentId}/${pin.marketType}/${pin.quoteCurrency} `
      + `vs observed ${observed.exchange}/${observed.instrumentId}/${observed.marketType}/${observed.quoteCurrency}`,
    );
  }
}

/**
 * Verify that every data source used by a decision belongs to the pinned venue
 * and market type, is timestamp-consistent, and does not mix spot with
 * perpetual prices. Returns alarms; an empty list means clean.
 */
export function checkVenueConsistency(
  pin: VenuePin,
  sources: readonly SourcedValue<unknown>[],
  opts: {
    atMs: number;
    freshness?: typeof DEFAULT_FRESHNESS;
    maxPriceDivergencePct?: number;
    maxSpreadPct?: number;
    missingFamilies?: string[];
  },
): VenueAlarm[] {
  const alarms = new Set<VenueAlarm>();
  const limits = opts.freshness ?? DEFAULT_FRESHNESS;
  if (sources.some((s) => s.exchange !== pin.exchange || s.instrumentId !== pin.instrumentId)) {
    alarms.add("CONTRACT_MISMATCH");
  }
  const times: number[] = [];
  const prices: Array<{ value: number; source: string; marketType: MarketType; observationMs: number | null }> = [];
  for (const s of sources) {
    if (s.source.includes("BOOK") || s.source.includes("DEPTH")) {
      if (!finite(s.observationMs) || opts.atMs - s.observationMs > limits.orderBookMs) alarms.add("STALE_ORDER_BOOK");
      else if (s.observationMs > opts.atMs + limits.orderBookMs) alarms.add("CLOCK_SKEW");
      continue;
    }
    if (s.source.includes("FUNDING")) {
      if (finite(s.observationMs) && opts.atMs - s.observationMs! > limits.fundingMs) alarms.add("STALE_FUNDING");
      continue;
    }
    if (finite(s.observationMs)) {
      times.push(s.observationMs!);
      if (opts.atMs - s.observationMs! > limits.candleMs) alarms.add("STALE_CANDLE");
      if (s.observationMs! > opts.atMs + limits.clockSkewMs) alarms.add("CLOCK_SKEW");
    }
    if (s.source.includes("PRICE") && typeof s.value === "number" && finite(s.value) && s.value > 0) {
      prices.push({ value: s.value, source: s.source, marketType: s.marketType, observationMs: s.observationMs });
    }
  }
  if (times.length > 1 && Math.max(...times) - Math.min(...times) > limits.crossSourceSkewMs) {
    alarms.add("CROSS_SOURCE_SKEW");
  }
  const spot = prices.filter((p) => p.marketType === "SPOT");
  const perp = prices.filter((p) => p.marketType === "PERPETUAL");
  if (spot.length && perp.length) alarms.add("CONTRACT_MISMATCH");
  if (perp.length > 1) {
    const hi = Math.max(...perp.map((p) => p.value));
    const lo = Math.min(...perp.map((p) => p.value));
    const divergence = lo > 0 ? ((hi - lo) / lo) * 100 : 0;
    if (divergence > (opts.maxPriceDivergencePct ?? 0.5)) alarms.add("PRICE_DIVERGENCE");
  }
  if (opts.maxSpreadPct !== undefined && opts.maxSpreadPct > 0 && sources.some(
    (s) => s.source.toUpperCase().includes("SPREAD") && typeof s.value === "number" && s.value > opts.maxSpreadPct!,
  )) alarms.add("ABNORMAL_SPREAD");
  if (opts.missingFamilies && opts.missingFamilies.length > 0) alarms.add("MISSING_MICROSTRUCTURE");
  return [...alarms].sort();
}

/** Reject absent, non-finite, non-positive or crossed top-of-book quotes. */
export function isValidTopOfBook(bid: unknown, ask: unknown): bid is number {
  return finite(bid) && finite(ask) && bid > 0 && ask > 0 && ask >= bid;
}

/** Invalid spread configuration must fail readiness, never disable the spread guard. */
export function parseMonitorMaxSpreadPct(raw: string | undefined): number {
  const value = raw === undefined || raw.trim() === "" ? 1 : Number(raw);
  if (!finite(value) || value <= 0 || value > 25) {
    throw new Error("V3_MONITOR_MAX_SPREAD_PCT must be a finite value greater than 0 and no more than 25");
  }
  return value;
}

/** A monitor is ready only while its latest market snapshot is healthy and recent. */
export function isVenueSnapshotReady(
  snapshot: Pick<VenueHealthSnapshot, "status" | "atMs"> | null | undefined,
  nowMs: number,
  maxAgeMs: number,
): boolean {
  if (!snapshot || snapshot.status !== "HEALTHY" || !finite(snapshot.atMs) || !finite(nowMs) || !finite(maxAgeMs) || maxAgeMs < 0) {
    return false;
  }
  const ageMs = nowMs - snapshot.atMs;
  return ageMs >= -30_000 && ageMs <= maxAgeMs;
}

/** Evaluate venue health from local observations and circuit/pause state. */
export function evaluateVenueHealth(
  exchange: ExchangeId,
  atMs: number,
  input: {
    providerUnavailable?: boolean;
    circuitOpen?: boolean;
    lastSuccessMs?: number | null;
    lastCandleMs?: number | null;
    lastBookMs?: number | null;
    lastFundingMs?: number | null;
    clockSkewMs?: number | null;
    crossSourceSkewMs?: number | null;
    spreadPct?: number | null;
    missingFamilies?: string[];
    freshness?: typeof DEFAULT_FRESHNESS;
    maxSpreadPct?: number;
  },
): VenueHealthSnapshot {
  const limits = input.freshness ?? DEFAULT_FRESHNESS;
  const age = (t: number | null | undefined) => finite(t) && t !== null ? atMs - t : null;
  const alarms = new Set<VenueAlarm>();
  if (input.providerUnavailable) alarms.add("PROVIDER_UNAVAILABLE");
  if (input.circuitOpen) alarms.add("CIRCUIT_OPEN");
  const candleAge = age(input.lastCandleMs);
  const bookAge = age(input.lastBookMs);
  const fundingAge = age(input.lastFundingMs);
  if (candleAge !== null && candleAge > limits.candleMs) alarms.add("STALE_CANDLE");
  if (bookAge !== null && bookAge > limits.orderBookMs) alarms.add("STALE_ORDER_BOOK");
  if (fundingAge !== null && fundingAge > limits.fundingMs) alarms.add("STALE_FUNDING");
  if ([candleAge, bookAge, fundingAge].some((v) => v !== null && v < -limits.clockSkewMs)) alarms.add("CLOCK_SKEW");
  if (input.clockSkewMs !== null && input.clockSkewMs !== undefined && Math.abs(input.clockSkewMs) > limits.clockSkewMs) alarms.add("CLOCK_SKEW");
  if (input.crossSourceSkewMs !== null && input.crossSourceSkewMs !== undefined && input.crossSourceSkewMs > limits.crossSourceSkewMs) alarms.add("CROSS_SOURCE_SKEW");
  if (input.spreadPct !== null && input.spreadPct !== undefined && input.maxSpreadPct !== undefined && input.spreadPct > input.maxSpreadPct) alarms.add("ABNORMAL_SPREAD");
  if (input.missingFamilies?.length) alarms.add("MISSING_MICROSTRUCTURE");
  const status = input.providerUnavailable || input.circuitOpen || alarms.has("CLOCK_SKEW") || alarms.has("CONTRACT_MISMATCH")
    ? "UNHEALTHY"
    : alarms.size > 0 ? "DEGRADED" : "HEALTHY";
  return {
    exchange, atMs,
    providerUnavailable: Boolean(input.providerUnavailable),
    circuitOpen: Boolean(input.circuitOpen),
    lastSuccessMs: input.lastSuccessMs ?? null,
    lastCandleMs: input.lastCandleMs ?? null,
    lastBookMs: input.lastBookMs ?? null,
    lastFundingMs: input.lastFundingMs ?? null,
    clockSkewMs: input.clockSkewMs ?? null,
    maxCrossSourceSkewMs: input.crossSourceSkewMs ?? null,
    spreadPct: input.spreadPct ?? null,
    missingFamilies: input.missingFamilies ?? [],
    alarms: [...alarms].sort(),
    status,
  };
}
