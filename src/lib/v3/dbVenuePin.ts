/**
 * DB-level immutable venue pinning (V3.1 P0-E).
 *
 * Validates venue pin identity before every insert/update of a signal,
 * candidate or paper position. Partial exits, stop updates and replay must
 * preserve the original pin; a venue outage never triggers silent substitution.
 */
import { assertSameVenue, sameVenue } from "./venue";
import { finite, type VenuePin } from "./types";

export class VenuePinViolation extends Error {
  constructor(message: string) { super(message); this.name = "VenuePinViolation"; }
}

export type VenuePinColumns = {
  v3Exchange: string;
  v3InstrumentId: string;
  v3MarketType: string;
  v3QuoteCurrency: string;
  v3VenuePin: VenuePin | null;
  v3SignalCreatedAtMs: number | null;
};

const KNOWN_MARKET_TYPES = new Set(["PERPETUAL", "SPOT", "USDT_PERPETUAL_LINEAR"]);

/** Validate pin structure, scalar columns and immutability against the stored row. */
export function validateVenuePinForWrite(args: {
  pin: VenuePin | null;
  row: {
    exchange?: string | null;
    symbol?: string | null;
    marketType?: string | null;
    v3Exchange?: string | null;
    v3InstrumentId?: string | null;
    v3MarketType?: string | null;
    v3QuoteCurrency?: string | null;
    v3VenuePin?: VenuePin | null;
    v3SignalCreatedAtMs?: number | null;
  };
  mode: "INSERT" | "UPDATE";
}): VenuePinColumns | null {
  const { pin, row, mode } = args;
  // Legacy rows written before V3.1 are allowed to remain unpinned; they are
  // never silently upgraded to a different venue during an update.
  if (!pin) {
    if (mode === "UPDATE" && row.v3VenuePin) {
      throw new VenuePinViolation("Cannot clear a pinned venue identity on update");
    }
    return null;
  }
  if (!pin.exchange || !pin.symbol || !pin.instrumentId || !pin.quoteCurrency
    || !KNOWN_MARKET_TYPES.has(pin.marketType) || !finite(pin.signalCreatedAtMs)) {
    throw new VenuePinViolation("Venue pin is incomplete or malformed");
  }
  if (!sameVenue(pin, { ...pin })) throw new VenuePinViolation("Venue pin failed identity check");
  // Scalars must agree with the pin, including when legacy `exchange` differs.
  // Legacy USDT_PERPETUAL_LINEAR is the same market as PERPETUAL for USDT perps.
  const normMarket = (v: string | null | undefined) =>
    v === "USDT_PERPETUAL_LINEAR" ? "PERPETUAL" : v;
  for (const [field, value, expected] of [
    ["exchange", row.exchange, pin.exchange],
    ["v3Exchange", row.v3Exchange, pin.exchange],
    ["symbol", row.symbol, pin.symbol],
    ["v3InstrumentId", row.v3InstrumentId, pin.instrumentId],
    ["marketType", normMarket(row.marketType), pin.marketType],
    ["v3MarketType", normMarket(row.v3MarketType), pin.marketType],
    ["v3QuoteCurrency", row.v3QuoteCurrency, pin.quoteCurrency],
  ] as const) {
    if (value !== undefined && value !== null && value !== expected) {
      throw new VenuePinViolation(`${field}=${value} contradicts pinned venue ${expected}`);
    }
  }
  if (row.v3SignalCreatedAtMs !== undefined && row.v3SignalCreatedAtMs !== null
    && row.v3SignalCreatedAtMs !== pin.signalCreatedAtMs) {
    throw new VenuePinViolation("Signal creation time cannot change");
  }
  if (row.v3VenuePin) {
    try { assertSameVenue(row.v3VenuePin, pin, `${mode} validation`); }
    catch (e) { throw new VenuePinViolation((e as Error).message); }
  }
  return {
    v3Exchange: pin.exchange,
    v3InstrumentId: pin.instrumentId,
    v3MarketType: pin.marketType,
    v3QuoteCurrency: pin.quoteCurrency,
    v3VenuePin: pin,
    v3SignalCreatedAtMs: pin.signalCreatedAtMs,
  };
}

/** Position updates (partial exit, stop adjustment, funding accrual) keep the signal's pin. */
export function assertPositionMatchesSignal(signalPin: VenuePin | null, positionPin: VenuePin | null): void {
  if (!signalPin || !positionPin) return;
  assertSameVenue(signalPin, positionPin, "position-to-signal consistency");
  if (signalPin.signalCreatedAtMs !== positionPin.signalCreatedAtMs) {
    throw new VenuePinViolation("Position pin creation time differs from the source signal");
  }
}

/** Degraded monitoring on a venue outage: report alarms, never substitute another venue. */
export function degradedMonitoringDecision(args: {
  pin: VenuePin;
  observed: VenuePin | null;
  venueUnavailable: boolean;
}) {
  if (args.observed && !sameVenue(args.pin, args.observed)) {
    return { mode: "HALTED" as const, reason: "Observed venue differs from pinned venue; substitution forbidden" };
  }
  if (args.venueUnavailable || !args.observed) {
    return { mode: "DEGRADED_MONITORING" as const, reason: "Pinned venue unavailable; protective exits and alarms remain, no substitution" };
  }
  return { mode: "NORMAL" as const, reason: "Pinned venue healthy" };
}
