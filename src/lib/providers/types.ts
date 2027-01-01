import { TF_MS, type Timeframe } from "@/lib/config";
import type { ContractMarket } from "@/lib/markets";
import type { MarketFlow } from "./flow";
import type { VenuePin } from "@/lib/v3/types";
import type { BookLevel } from "@/lib/v3/executionV3";
import type { AggressorFlowResult, LiquidationResult, OpenInterestResult } from "./v3Exchange";

export type Candle = {
  openTimeMs: number;
  closeTimeMs: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number; // base-asset volume
  turnover: number; // quote (USDT) volume
  /** True when the exchange returned a still-forming bar. Never include in indicators/replay. */
  inProgress?: boolean;
};

export type QuantityRules = { step: number; min: number; max: number; minNotional?: number };

export type InstrumentInfo = {
  symbol: string; // canonical form, e.g. BTCUSDT
  providerSymbol: string;
  baseCoin: string;
  quoteCoin: string;
  tickSize: number;
  /** Native market-order lot constraints, absent when not supplied. */
  quantityRules?: QuantityRules;
  pricePrecision: number;
  status: string;
  listedAt?: number | null;
  /** What the contract follows, where the exchange says so. */
  market?: ContractMarket;
  provider: string;
};

export type Ticker = {
  symbol: string;
  lastPrice: number;
  volume24h: number; // base
  turnover24h: number; // quote (USDT)
  priceChangePct24h: number;
  high24h?: number;
  low24h?: number;
  ts: number;
};

export type FundingRatePoint = { fundingTimeMs: number; rate: number };

export type MarketProvider = {
  id: string;
  label: string;
  exchange: string;
  reachable: boolean;
  blockedReason?: string;
  listInstruments(): Promise<InstrumentInfo[]>;
  listTickers(): Promise<Ticker[]>;
  getKlines(args: {
    symbol: string;
    tf: Timeframe;
    startMs?: number;
    endMs?: number;
    limit: number;
  }): Promise<Candle[]>;
  /** Last settled funding rate as a fraction, where the exchange offers it. */
  getFundingRate?(symbol: string): Promise<number | null>;
  /**
   * Optional public funding history. Rates are fractions, as returned by the
   * exchange. This is data only: it never creates, signs, or sends an order.
   */
  getFundingHistory?(args: { symbol: string; startMs?: number; endMs?: number; limit?: number }): Promise<FundingRatePoint[]>;
  /** Bid-ask spread of every pair, in percent of the middle price. */
  listSpreads?(): Promise<Map<string, number>>;
  /** Order book, funding and open interest right now. */
  getFlow?(symbol: string): Promise<MarketFlow>;

  /* ---- Optional V3 microstructure capabilities (all optional for compatibility) ---- */

  /** Immutable venue/contract identity for this provider. */
  venuePin?(symbol: string, atMs: number): VenuePin;
  /** Timestamped open-interest observations. Never infer direction from OI alone. */
  getOpenInterestHistory?(args: { symbol: string; limit?: number }): Promise<Array<{ value: number; timestampMs: number }>>;
  /** Native aggregate-trade aggressor sides. Returns null/undefined when unavailable. */
  getAggressorFlow?(args: { symbol: string; limit?: number }): Promise<Array<{ timestampMs: number; takerBuyVolume: number; takerSellVolume: number }> | null>;
  /** Multi-level L2 order book with an observation timestamp. */
  getOrderBook?(args: { symbol: string; depth?: number }): Promise<{ bids: BookLevel[]; asks: BookLevel[]; observationMs: number | null } | null>;
  /** Spot reference price with market type and observation timestamp. */
  getSpotReference?(symbol: string): Promise<{ price: number; observationMs: number | null; marketType: "SPOT" } | null>;
  /** Native liquidation stream summary. Returns null when the venue has no reliable feed. */
  getLiquidations?(args: { symbol: string; limit?: number }): Promise<Array<{ timestampMs: number; longLiquidationUsd: number; shortLiquidationUsd: number; price?: number }> | null>;
  /** Provenanced, venue-native production scoring inputs. */
  getOpenInterestObservation?(args: { symbol: string; limit?: number }): Promise<OpenInterestResult>;
  getAggressorFlowObservation?(args: { symbol: string; limit?: number }): Promise<AggressorFlowResult>;
  getLiquidationObservation?(args: { symbol: string }): Promise<LiquidationResult | null>;
  /** Funding settlement interval for this venue, in milliseconds. */
  fundingIntervalMs?: number;
};

export function providerError(message: string, opts?: { status?: number; blocked?: boolean }) {
  const err = new Error(message) as Error & { status?: number; blocked?: boolean };
  err.status = opts?.status;
  err.blocked = opts?.blocked ?? false;
  return err;
}

export function isBlocked(err: unknown): boolean {
  const e = err as { status?: number; blocked?: boolean; message?: string };
  if (e?.blocked) return true;
  const s = e?.status;
  if (s === 403 || s === 451) return true;
  const msg = e?.message ?? "";
  return /CloudFront|restricted location|blocked from your country|geo-block/i.test(msg);
}

export function intervalMs(tf: Timeframe): number {
  return TF_MS[tf];
}

/**
 * Data validation. Bars must be well-formed, monotonic and spaced by ~one interval.
 * The provider-specific "bucket start" alignment (e.g. some venues anchor daily
 * candles to UTC+8) is not enforced here; the platform uses the `1Dutc` bar for
 * daily data so that all timestamps remain UTC-standardised.
 */
export function validateCandles(raw: Candle[], tf: Timeframe): Candle[] {
  const step = intervalMs(tf);
  const out: Candle[] = [];
  let lastOpen = -1;
  for (const c of raw) {
    const duration = c.closeTimeMs - c.openTimeMs + 1;
    const ok =
      Number.isFinite(c.openTimeMs) &&
      Number.isFinite(c.open) &&
      Number.isFinite(c.high) &&
      Number.isFinite(c.low) &&
      Number.isFinite(c.close) &&
      c.high >= Math.max(c.open, c.close) &&
      c.low <= Math.min(c.open, c.close) &&
      c.high >= c.low &&
      c.close > 0 &&
      Math.abs(duration - step) <= step * 0.02 &&
      c.openTimeMs > lastOpen &&
      (lastOpen < 0 || c.openTimeMs - lastOpen <= step * 2);
    if (!ok) continue; // drop malformed / duplicate / unordered bars
    out.push(c);
    lastOpen = c.openTimeMs;
  }
  return out;
}

/** Drop exchange bars whose close is still in the future, including partial bars. */
export function closedCandles<T extends Candle>(candles: T[], atMs = Date.now()): T[] {
  return candles.filter((c) => !c.inProgress && c.closeTimeMs <= atMs);
}
