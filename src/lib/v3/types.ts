/**
 * V3 shared typed contracts. Every market observation carries provenance and a
 * quality assessment; missing data is never silently converted into a neutral
 * "bullish" or "bearish" value.
 *
 * Percentages are percent of notional unless a name ends in `Rate` or `Frac`
 * (fractions, e.g. funding 0.0001 = 0.01%).
 */

export type ExchangeId =
  | "BINANCE" | "BYBIT" | "OKX" | "BITGET" | "GATE" | "PIONEX" | (string & {});

export type MarketType = "SPOT" | "PERPETUAL" | "DELIVERY_FUTURES" | "UNKNOWN";
export type ContractSide = "LONG" | "SHORT";

/** Immutable identity of the venue and contract that produced a signal or position. */
export type VenuePin = {
  exchange: ExchangeId;
  /** Canonical platform symbol, e.g. BTCUSDT. */
  symbol: string;
  /** Exchange-specific instrument identifier (symbol or instrumentId). */
  instrumentId: string;
  marketType: MarketType;
  quoteCurrency: string;
  baseCurrency?: string;
  priceSource: string;
  fundingSource: string | null;
  basisSource: string | null;
  orderBookSource: string | null;
  signalCreatedAtMs: number;
};

export type QualityStatus = "OK" | "STALE" | "INCOMPLETE" | "INCONSISTENT" | "UNSUPPORTED" | "INVALID";
export type SourceMethod = "EXCHANGE_NATIVE" | "DERIVED" | "FALLBACK_ESTIMATE" | "UNKNOWN";

/** Provenance envelope mandated for every V3 microstructure observation. */
export type Observation<T> = {
  value: T | null;
  exchange: ExchangeId;
  instrumentId: string;
  marketType: MarketType;
  /** Timestamp of the exchange observation (never the local receive time). */
  observationMs: number | null;
  receiveMs: number | null;
  /** Milliseconds between observation and reference/decision time. */
  ageMs: number | null;
  status: QualityStatus;
  method: SourceMethod;
  missing: boolean;
  stale: boolean;
  reason?: string;
};

export type FreshnessThresholds = {
  candleMs: number;
  orderBookMs: number;
  fundingMs: number;
  openInterestMs: number;
  tradeFlowMs: number;
  liquidationMs: number;
  basisMs: number;
  /** Maximum allowed skew between two sources used in the same decision. */
  crossSourceSkewMs: number;
  /** Maximum allowed absolute clock skew against local receive time. */
  clockSkewMs: number;
};

export const DEFAULT_FRESHNESS: FreshnessThresholds = {
  candleMs: 5 * 60_000,
  orderBookMs: 30_000,
  fundingMs: 12 * 60 * 60_000,
  openInterestMs: 15 * 60_000,
  tradeFlowMs: 60_000,
  liquidationMs: 60_000,
  basisMs: 30_000,
  crossSourceSkewMs: 60_000,
  clockSkewMs: 120_000,
};

export type TimestampedValue = {
  value: number;
  timestampMs: number;
};

/** Open interest history and multi-window change features. */
export type OpenInterestFeature = {
  currentOi: number | null;
  unit: "CONTRACTS" | "BASE" | "USD" | "UNKNOWN";
  changeAbs: number | null;
  changePct: number | null;
  /** Second difference of OI over consecutive equal windows. */
  acceleration: number | null;
  windows: Record<string, { changeAbs: number | null; changePct: number | null }>;
  /** Aligned to the signal timeframe in milliseconds. */
  alignedToTimeframeMs: number | null;
  alignedChangePct: number | null;
  history: TimestampedValue[];
  observation: Observation<number>;
};

/** Aggressor / taker flow from native trade or aggregate-trade feeds. */
export type TakerFlowFeature = {
  takerBuyVolume: number | null;
  takerSellVolume: number | null;
  /** (buy - sell) / (buy + sell) */
  imbalance: number | null;
  /** buy - sell */
  aggressorDelta: number | null;
  /** Imbalance normalised by total volume and realised volatility. */
  volumeNormalisedImbalance: number | null;
  rollingWindows: Record<string, { imbalance: number | null; delta: number | null }>;
  observation: Observation<number>;
};

/** Cumulative volume delta; fabricated candle-derived CVD is forbidden. */
export type CvdFeature = {
  /** Session cumulative delta from native aggressor-side trades. */
  sessionCvd: number | null;
  /** Rolling window CVD. */
  rollingCvd: number | null;
  /** Delta of CVD over the last n observations. */
  cvdSlope: number | null;
  sessionResetMs: number | null;
  exchange: ExchangeId;
  instrumentId: string;
  method: SourceMethod;
  observation: Observation<number>;
};

export type BasisFeature = {
  spotPrice: number | null;
  perpetualMarkPrice: number | null;
  indexPrice: number | null;
  /** perp - spot */
  absoluteBasis: number | null;
  /** (perp - spot) / spot */
  percentageBasis: number | null;
  basisAcceleration: number | null;
  /** Deviation of current basis from its rolling mean, in basis points. */
  basisDivergenceBps: number | null;
  crossVenue: Array<{ exchange: ExchangeId; percentageBasis: number | null; skewMs: number | null }>;
  observation: Observation<number>;
};

export type FundingObservation = {
  rate: number;
  timestampMs: number;
  /** ACTUAL = settled/observed; ESTIMATED = model prediction; FALLBACK = conservative stress. */
  kind: "ACTUAL" | "ESTIMATED" | "FALLBACK";
  source: string;
  exchange: ExchangeId;
  instrumentId: string;
};

export type FundingFeature = {
  currentRate: number | null;
  history: FundingObservation[];
  /** current - previous */
  delta: number | null;
  /** delta - previous delta */
  acceleration: number | null;
  estimatedNextRate: number | null;
  settlementIntervalMs: number;
  annualisedRatePct: number | null;
  holdingPeriodProjectionPct: number | null;
  observation: Observation<number>;
};

export type LiquidationFeature = {
  longLiquidationVolumeUsd: number | null;
  shortLiquidationVolumeUsd: number | null;
  /** (long - short) / (long + short) */
  imbalance: number | null;
  rollingIntensityUsd: number | null;
  /** Empirical percentile of current intensity against its rolling history (0..100). */
  abnormalPercentile: number | null;
  /** Absolute price displacement over the liquidation window divided by realized volatility. */
  priceDisplacementVolNormalised: number | null;
  cascadeState: "NORMAL" | "ELEVATED" | "CASCADE" | "UNKNOWN";
  observation: Observation<number>;
};

export type MicrostructureFeatures = {
  openInterest: OpenInterestFeature | null;
  takerFlow: TakerFlowFeature | null;
  cvd: CvdFeature | null;
  basis: BasisFeature | null;
  funding: FundingFeature | null;
  liquidations: LiquidationFeature | null;
  quality: {
    availableFamilies: string[];
    missingFamilies: string[];
    staleFamilies: string[];
    worstStatus: QualityStatus;
    maxAgeMs: number | null;
  };
};

export const finite = (v: unknown): v is number =>
  typeof v === "number" && Number.isFinite(v);

export const clamp = (v: number, lo: number, hi: number): number =>
  Math.min(hi, Math.max(lo, v));

export const nowMs = (): number => Date.now();

export function makeObservation<T>(
  args: {
    value: T | null;
    exchange: ExchangeId;
    instrumentId: string;
    marketType?: MarketType;
    observationMs: number | null;
    receiveMs?: number | null;
    referenceMs?: number | null;
    maxAgeMs: number;
    method?: SourceMethod;
    reason?: string;
    status?: QualityStatus;
  },
): Observation<T> {
  const receiveMs = args.receiveMs ?? null;
  const referenceMs = args.referenceMs ?? receiveMs;
  const ageMs = args.observationMs !== null && referenceMs !== null
    ? Math.max(0, referenceMs - args.observationMs)
    : null;
  const missing = args.value === null;
  const stale = !missing && ageMs !== null && ageMs > args.maxAgeMs;
  const invalid = args.observationMs !== null && receiveMs !== null && args.observationMs > receiveMs + DEFAULT_FRESHNESS.clockSkewMs;
  const status: QualityStatus = args.status
    ?? (invalid ? "INCONSISTENT"
      : missing ? "UNSUPPORTED"
        : stale ? "STALE"
          : "OK");
  return {
    value: missing ? null : args.value,
    exchange: args.exchange,
    instrumentId: args.instrumentId,
    marketType: args.marketType ?? "UNKNOWN",
    observationMs: args.observationMs,
    receiveMs,
    ageMs,
    status,
    method: args.method ?? "EXCHANGE_NATIVE",
    missing,
    stale,
    ...(args.reason ? { reason: args.reason } : {}),
  };
}
