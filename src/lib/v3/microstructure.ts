/**
 * Timestamped market microstructure feature engineering (V3 P0).
 *
 * Every function is pure and deterministic. History is filtered to `asOfMs` so
 * a simulated decision can never see a future observation (no look-ahead bias).
 * Inputs that the venue does not provide return `null` with an explicit
 * UNSUPPORTED observation — CVD is never reconstructed from candle volume.
 */
import {
  clamp,
  DEFAULT_FRESHNESS,
  finite,
  makeObservation,
  type BasisFeature,
  type CvdFeature,
  type ExchangeId,
  type FundingFeature,
  type FundingObservation,
  type LiquidationFeature,
  type MarketType,
  type MicrostructureFeatures,
  type Observation,
  type OpenInterestFeature,
  type SourceMethod,
  type TakerFlowFeature,
  type TimestampedValue,
} from "./types";

export type VenueContext = {
  exchange: ExchangeId;
  instrumentId: string;
  marketType?: MarketType;
  receiveMs?: number | null;
  asOfMs?: number | null;
};

const pctChange = (now: number, then: number): number | null =>
  then > 0 ? ((now - then) / then) * 100 : null;

/** Nearest observation at or before `atMs`; never returns a future value. */
export function asOf<T extends { timestampMs: number }>(rows: readonly T[], atMs: number): T | null {
  let best: T | null = null;
  for (const row of rows) {
    if (!finite(row.timestampMs) || row.timestampMs > atMs) continue;
    if (!best || row.timestampMs >= best.timestampMs) best = row;
  }
  return best;
}

function cleanHistory(rows: readonly TimestampedValue[], asOfMs: number): TimestampedValue[] {
  return rows
    .filter((r) => finite(r.value) && r.value >= 0 && finite(r.timestampMs) && r.timestampMs <= asOfMs)
    .sort((a, b) => a.timestampMs - b.timestampMs)
    .filter((r, i, all) => i === 0 || r.timestampMs > all[i - 1].timestampMs);
}

/**
 * Open interest direction is NOT a directional signal by itself. These features
 * report magnitude, change and acceleration only; interpretation belongs to the
 * feature-scoring layer together with price, taker flow and liquidations.
 */
export function computeOpenInterest(
  ctx: VenueContext,
  history: readonly TimestampedValue[],
  opts: {
    unit?: OpenInterestFeature["unit"];
    windowsMs?: Record<string, number>;
    timeframeMs?: number;
    maxAgeMs?: number;
    sourceMethod?: SourceMethod;
  } = {},
): OpenInterestFeature {
  const maxAgeMs = opts.maxAgeMs ?? DEFAULT_FRESHNESS.openInterestMs;
  const asOfMs = ctx.asOfMs ?? ctx.receiveMs ?? Number.POSITIVE_INFINITY;
  const clean = cleanHistory(history, asOfMs);
  const last = clean.at(-1) ?? null;
  const obs = makeObservation<number>({
    value: last?.value ?? null,
    exchange: ctx.exchange, instrumentId: ctx.instrumentId, marketType: ctx.marketType,
    observationMs: last?.timestampMs ?? null, receiveMs: ctx.receiveMs,
    referenceMs: ctx.asOfMs, maxAgeMs, method: opts.sourceMethod ?? "EXCHANGE_NATIVE",
    reason: last === null ? "No open interest observations available at or before decision time" : undefined,
  });
  const windowsMs = opts.windowsMs ?? { "1h": 3_600_000, "4h": 14_400_000, "24h": 86_400_000 };
  const atOffset = (ms: number) => asOf(clean, (last?.timestampMs ?? asOfMs) - ms)?.value ?? null;
  const windows: OpenInterestFeature["windows"] = {};
  for (const [name, ms] of Object.entries(windowsMs)) {
    const prior = atOffset(ms);
    windows[name] = { changeAbs: last && prior !== null ? last.value - prior : null, changePct: last && prior !== null ? pctChange(last.value, prior) : null };
  }
  // Acceleration: change over the most recent window minus the preceding equal window.
  const firstWindowMs = Object.values(windowsMs)[0] ?? 3_600_000;
  const w0 = atOffset(0);
  const w1 = atOffset(firstWindowMs);
  const w2 = atOffset(2 * firstWindowMs);
  const acceleration = w0 !== null && w1 !== null && w2 !== null ? (w0 - w1) - (w1 - w2) : null;
  const timeframeMs = opts.timeframeMs ?? null;
  const alignedPrior = timeframeMs !== null && last ? atOffset(timeframeMs) : null;
  return {
    currentOi: obs.value,
    unit: opts.unit ?? "UNKNOWN",
    changeAbs: windows["1h"]?.changeAbs ?? null,
    changePct: windows["1h"]?.changePct ?? null,
    acceleration,
    windows,
    alignedToTimeframeMs: timeframeMs,
    alignedChangePct: last && alignedPrior !== null ? pctChange(last.value, alignedPrior) : null,
    history: clean,
    observation: obs,
  };
}

export type TradeSideRow = {
  timestampMs: number;
  takerBuyVolume: number;
  takerSellVolume: number;
  exchange?: ExchangeId;
  instrumentId?: string;
};

/**
 * Aggressor / taker imbalance from exchange-native trade or aggregate-trade
 * feeds. `realizedVolatility` (fraction of price) normalises imbalance so that
 * quiet markets do not look like strong flow.
 */
export function computeTakerFlow(
  ctx: VenueContext,
  rows: readonly TradeSideRow[],
  opts: {
    rollingWindowsMs?: number[];
    realizedVolatility?: number | null;
    maxAgeMs?: number;
    sourceMethod?: SourceMethod;
  } = {},
): TakerFlowFeature {
  const maxAgeMs = opts.maxAgeMs ?? DEFAULT_FRESHNESS.tradeFlowMs;
  const asOfMs = ctx.asOfMs ?? ctx.receiveMs ?? Number.POSITIVE_INFINITY;
  const clean = rows
    .filter((r) => finite(r.timestampMs) && r.timestampMs <= asOfMs
      && finite(r.takerBuyVolume) && r.takerBuyVolume >= 0
      && finite(r.takerSellVolume) && r.takerSellVolume >= 0
      && (!ctx.instrumentId || !r.instrumentId || r.instrumentId === ctx.instrumentId))
    .sort((a, b) => a.timestampMs - b.timestampMs);
  const last = clean.at(-1) ?? null;
  const sum = (fromMs: number, toMs: number) => {
    let buy = 0, sell = 0, found = false;
    for (const r of clean) {
      if (r.timestampMs < fromMs || r.timestampMs > toMs) continue;
      buy += r.takerBuyVolume; sell += r.takerSellVolume; found = true;
    }
    return found ? { buy, sell, total: buy + sell, imbalance: buy + sell > 0 ? (buy - sell) / (buy + sell) : null, delta: buy - sell } : null;
  };
  const latest = last ? sum(last.timestampMs, last.timestampMs) : null;
  const obs = makeObservation<number>({
    value: latest?.imbalance ?? null,
    exchange: ctx.exchange, instrumentId: ctx.instrumentId, marketType: ctx.marketType,
    observationMs: last?.timestampMs ?? null, receiveMs: ctx.receiveMs,
    referenceMs: ctx.asOfMs, maxAgeMs, method: opts.sourceMethod ?? "EXCHANGE_NATIVE",
    reason: last === null ? "No native aggressor-side trade data from this venue" : undefined,
  });
  const rollingWindows: TakerFlowFeature["rollingWindows"] = {};
  const endMs = last?.timestampMs ?? asOfMs;
  for (const ms of opts.rollingWindowsMs ?? [5 * 60_000, 15 * 60_000, 60 * 60_000]) {
    const w = sum(endMs - ms, endMs);
    rollingWindows[`${ms / 60_000}m`] = { imbalance: w?.imbalance ?? null, delta: w?.delta ?? null };
  }
  const vol = opts.realizedVolatility ?? null;
  const volumeNormalisedImbalance = latest?.imbalance !== null && latest?.imbalance !== undefined && vol !== null && vol > 0
    ? clamp(latest.imbalance / vol, -5, 5)
    : null;
  return {
    takerBuyVolume: latest?.buy ?? null,
    takerSellVolume: latest?.sell ?? null,
    imbalance: obs.value,
    aggressorDelta: latest?.delta ?? null,
    volumeNormalisedImbalance,
    rollingWindows,
    observation: obs,
  };
}

/**
 * Cumulative volume delta from a native aggressor-side trade stream.
 *
 * Reset semantics: session boundaries are explicit UTC epochs in `sessionResetMs`
 * (e.g. every 24h). A gap larger than `maxGapMs` between observations marks an
 * interrupted feed and invalidates the accumulated value rather than silently
 * carrying stale CVD forward.
 */
export function computeCvd(
  ctx: VenueContext,
  rows: readonly TradeSideRow[],
  opts: {
    sessionStartMs?: number;
    sessionLengthMs?: number;
    maxGapMs?: number;
    rollingWindowMs?: number;
    maxAgeMs?: number;
    sourceMethod?: SourceMethod;
  } = {},
): CvdFeature {
  const maxAgeMs = opts.maxAgeMs ?? DEFAULT_FRESHNESS.tradeFlowMs;
  const sessionLengthMs = opts.sessionLengthMs ?? 86_400_000;
  const maxGapMs = opts.maxGapMs ?? 15 * 60_000;
  const rollingWindowMs = opts.rollingWindowMs ?? 60 * 60_000;
  const asOfMs = ctx.asOfMs ?? ctx.receiveMs ?? Number.POSITIVE_INFINITY;
  const clean = rows
    .filter((r) => finite(r.timestampMs) && r.timestampMs <= asOfMs
      && finite(r.takerBuyVolume) && finite(r.takerSellVolume)
      && r.takerBuyVolume >= 0 && r.takerSellVolume >= 0)
    .sort((a, b) => a.timestampMs - b.timestampMs);
  const sessionStartMs = opts.sessionStartMs ?? (clean.length ? Math.floor(clean.at(-1)!.timestampMs / sessionLengthMs) * sessionLengthMs : null);
  const inSession = sessionStartMs === null ? [] : clean.filter((r) => r.timestampMs >= sessionStartMs);
  let sessionCvd: number | null = null;
  let gapBroken = false;
  for (let i = 0; i < inSession.length; i++) {
    if (i > 0 && inSession[i].timestampMs - inSession[i - 1].timestampMs > maxGapMs) gapBroken = true;
    sessionCvd = (sessionCvd ?? 0) + (inSession[i].takerBuyVolume - inSession[i].takerSellVolume);
  }
  if (gapBroken) sessionCvd = null;
  const rollingRows = inSession.filter((r) => sessionStartMs !== null && r.timestampMs >= sessionStartMs && (clean.at(-1)!.timestampMs - r.timestampMs) <= rollingWindowMs);
  const rollingCvd = gapBroken || !rollingRows.length
    ? null
    : rollingRows.reduce((a, r) => a + (r.takerBuyVolume - r.takerSellVolume), 0);
  const cvdSlope = sessionCvd !== null && rollingCvd !== null && rollingRows.length > 1
    ? rollingCvd / rollingRows.length
    : null;
  const last = clean.at(-1) ?? null;
  const method: SourceMethod = opts.sourceMethod ?? "EXCHANGE_NATIVE";
  return {
    sessionCvd,
    rollingCvd,
    cvdSlope,
    sessionResetMs: sessionStartMs,
    exchange: ctx.exchange,
    instrumentId: ctx.instrumentId,
    method,
    observation: makeObservation<number>({
      value: sessionCvd,
      exchange: ctx.exchange, instrumentId: ctx.instrumentId, marketType: ctx.marketType,
      observationMs: last?.timestampMs ?? null, receiveMs: ctx.receiveMs,
      referenceMs: ctx.asOfMs, maxAgeMs, method,
      status: gapBroken ? "INCOMPLETE" : undefined,
      reason: last === null ? "CVD requires native aggressor-side trade data; candle volume is not a substitute"
        : gapBroken ? "Trade feed gap exceeds maxGapMs; accumulated CVD reset" : undefined,
    }),
  };
}

/**
 * Spot/perpetual basis. Spot and perpetual prices must carry explicit market
 * types; mixing them without metadata is rejected as INCONSISTENT.
 */
export function computeBasis(
  ctx: VenueContext,
  input: {
    spotPrice: number | null;
    spotObservationMs: number | null;
    perpetualMarkPrice: number | null;
    perpetualObservationMs: number | null;
    indexPrice?: number | null;
    basisHistory?: TimestampedValue[];
    crossVenue?: Array<{ exchange: ExchangeId; percentageBasis: number | null; skewMs: number | null }>;
    marketType?: MarketType;
    maxAgeMs?: number;
  },
): BasisFeature {
  const maxAgeMs = input.maxAgeMs ?? DEFAULT_FRESHNESS.basisMs;
  const iface = input.marketType ?? ctx.marketType ?? "PERPETUAL";
  const mismatch = iface !== "PERPETUAL" && input.perpetualMarkPrice !== null;
  const obsMs = input.spotObservationMs !== null && input.perpetualObservationMs !== null
    ? Math.min(input.spotObservationMs, input.perpetualObservationMs)
    : input.perpetualObservationMs ?? input.spotObservationMs;
  const skewMs = input.spotObservationMs !== null && input.perpetualObservationMs !== null
    ? Math.abs(input.spotObservationMs - input.perpetualObservationMs)
    : null;
  const consistent = !mismatch && input.spotPrice !== null && input.perpetualMarkPrice !== null
    && input.spotPrice > 0 && input.perpetualMarkPrice > 0
    && (skewMs === null || skewMs <= DEFAULT_FRESHNESS.crossSourceSkewMs);
  const absoluteBasis = consistent ? input.perpetualMarkPrice! - input.spotPrice! : null;
  const percentageBasis = consistent ? (absoluteBasis! / input.spotPrice!) * 100 : null;
  const history = cleanHistory(input.basisHistory ?? [], ctx.asOfMs ?? ctx.receiveMs ?? Number.POSITIVE_INFINITY);
  const lastBasis = history.at(-1) ?? null;
  const priorBasis = history.length > 1 ? history.at(-2)! : null;
  const acceleration = lastBasis && priorBasis && history.length > 2
    ? (lastBasis.value - priorBasis.value) - (priorBasis.value - history.at(-3)!.value)
    : null;
  const mean = history.length ? history.reduce((a, r) => a + r.value, 0) / history.length : null;
  const basisDivergenceBps = percentageBasis !== null && mean !== null ? (percentageBasis - mean) * 100 : null;
  return {
    spotPrice: input.spotPrice,
    perpetualMarkPrice: input.perpetualMarkPrice,
    indexPrice: input.indexPrice ?? null,
    absoluteBasis,
    percentageBasis,
    basisAcceleration: acceleration,
    basisDivergenceBps,
    crossVenue: input.crossVenue ?? [],
    observation: makeObservation<number>({
      value: percentageBasis,
      exchange: ctx.exchange, instrumentId: ctx.instrumentId, marketType: iface,
      observationMs: obsMs, receiveMs: ctx.receiveMs, referenceMs: ctx.asOfMs,
      maxAgeMs, method: "EXCHANGE_NATIVE",
      status: mismatch || (skewMs !== null && skewMs > DEFAULT_FRESHNESS.crossSourceSkewMs) ? "INCONSISTENT" : undefined,
      reason: mismatch ? "Spot and perpetual prices mixed without explicit market-type metadata"
        : skewMs !== null && skewMs > DEFAULT_FRESHNESS.crossSourceSkewMs ? `Spot/perpetual timestamp skew ${skewMs}ms exceeds limit` : undefined,
    }),
  };
}

/** Funding acceleration and projections, with strict ACTUAL/ESTIMATED/FALLBACK separation. */
export function computeFundingFeature(
  ctx: VenueContext,
  input: {
    history: readonly FundingObservation[];
    settlementIntervalMs: number;
    holdingDurationMs?: number;
    estimatedNextRate?: number | null;
    fallbackRate?: number | null;
    maxAgeMs?: number;
  },
): FundingFeature {
  const maxAgeMs = input.maxAgeMs ?? DEFAULT_FRESHNESS.fundingMs;
  const asOfMs = ctx.asOfMs ?? ctx.receiveMs ?? Number.POSITIVE_INFINITY;
  const clean = input.history
    .filter((r) => finite(r.rate) && finite(r.timestampMs) && r.timestampMs <= asOfMs
      && r.exchange === ctx.exchange && (!ctx.instrumentId || r.instrumentId === ctx.instrumentId))
    .sort((a, b) => a.timestampMs - b.timestampMs);
  const actuals = clean.filter((r) => r.kind === "ACTUAL");
  const current = actuals.at(-1) ?? null;
  const prior = actuals.length > 1 ? actuals.at(-2)! : null;
  const before = actuals.length > 2 ? actuals.at(-3)! : null;
  const delta = current && prior ? current.rate - prior.rate : null;
  const priorDelta = prior && before ? prior.rate - before.rate : null;
  const acceleration = delta !== null && priorDelta !== null ? delta - priorDelta : null;
  const interval = input.settlementIntervalMs > 0 ? input.settlementIntervalMs : 8 * 3_600_000;
  const periodsPerYear = (365 * 86_400_000) / interval;
  const holdingMs = input.holdingDurationMs ?? 0;
  const method: SourceMethod = input.estimatedNextRate !== null && input.estimatedNextRate !== undefined
    ? "DERIVED" : current ? "EXCHANGE_NATIVE" : "FALLBACK_ESTIMATE";
  return {
    currentRate: current?.rate ?? null,
    history: clean,
    delta,
    acceleration,
    estimatedNextRate: input.estimatedNextRate ?? null,
    settlementIntervalMs: interval,
    annualisedRatePct: current ? current.rate * periodsPerYear * 100 : null,
    holdingPeriodProjectionPct: current && holdingMs > 0
      ? current.rate * Math.max(1, Math.ceil(holdingMs / interval)) * 100
      : null,
    observation: makeObservation<number>({
      value: current?.rate ?? input.estimatedNextRate ?? input.fallbackRate ?? null,
      exchange: ctx.exchange, instrumentId: ctx.instrumentId, marketType: ctx.marketType,
      observationMs: input.estimatedNextRate != null ? asOfMs : current?.timestampMs ?? null,
      receiveMs: ctx.receiveMs, referenceMs: ctx.asOfMs, maxAgeMs, method,
      status: current === null && input.estimatedNextRate == null ? "UNSUPPORTED" : undefined,
      reason: current === null ? "No actual funding rate from this venue; projection is not actual funding" : undefined,
    }),
  };
}

export type LiquidationRow = {
  timestampMs: number;
  longLiquidationUsd: number;
  shortLiquidationUsd: number;
  price?: number;
};

/** Liquidation cascade detection. Venues without a feed return UNKNOWN, never zeros. */
export function computeLiquidationFeature(
  ctx: VenueContext,
  rows: readonly LiquidationRow[],
  opts: {
    rollingWindowMs?: number;
    historyWindows?: number;
    realizedVolatility?: number | null;
    elevatedPercentile?: number;
    cascadePercentile?: number;
    maxAgeMs?: number;
    sourceMethod?: SourceMethod;
  } = {},
): LiquidationFeature {
  const maxAgeMs = opts.maxAgeMs ?? DEFAULT_FRESHNESS.liquidationMs;
  const rollingWindowMs = opts.rollingWindowMs ?? 15 * 60_000;
  const elevatedPercentile = opts.elevatedPercentile ?? 90;
  const cascadePercentile = opts.cascadePercentile ?? 98;
  const asOfMs = ctx.asOfMs ?? ctx.receiveMs ?? Number.POSITIVE_INFINITY;
  const clean = rows
    .filter((r) => finite(r.timestampMs) && r.timestampMs <= asOfMs
      && finite(r.longLiquidationUsd) && r.longLiquidationUsd >= 0
      && finite(r.shortLiquidationUsd) && r.shortLiquidationUsd >= 0)
    .sort((a, b) => a.timestampMs - b.timestampMs);
  const last = clean.at(-1) ?? null;
  if (!last) {
    return {
      longLiquidationVolumeUsd: null, shortLiquidationVolumeUsd: null, imbalance: null,
      rollingIntensityUsd: null, abnormalPercentile: null, priceDisplacementVolNormalised: null,
      cascadeState: "UNKNOWN",
      observation: makeObservation<number>({
        value: null, exchange: ctx.exchange, instrumentId: ctx.instrumentId, marketType: ctx.marketType,
        observationMs: null, receiveMs: ctx.receiveMs, referenceMs: ctx.asOfMs, maxAgeMs,
        method: opts.sourceMethod ?? "EXCHANGE_NATIVE",
        reason: "Venue does not provide reliable liquidation flow data",
      }),
    };
  }
  const endMs = last.timestampMs;
  const windowRows = clean.filter((r) => r.timestampMs >= endMs - rollingWindowMs);
  const longVol = windowRows.reduce((a, r) => a + r.longLiquidationUsd, 0);
  const shortVol = windowRows.reduce((a, r) => a + r.shortLiquidationUsd, 0);
  const intensity = longVol + shortVol;
  const imbalance = intensity > 0 ? (longVol - shortVol) / intensity : null;
  // Percentile against non-overlapping historical windows strictly before this one.
  const bucketSize = rollingWindowMs;
  const historyBuckets: number[] = [];
  const buckets = new Map<number, number>();
  for (const r of clean) {
    const b = Math.floor(r.timestampMs / bucketSize) * bucketSize;
    if (b >= Math.floor(endMs / bucketSize) * bucketSize) continue;
    buckets.set(b, (buckets.get(b) ?? 0) + r.longLiquidationUsd + r.shortLiquidationUsd);
  }
  for (const v of buckets.values()) historyBuckets.push(v);
  const percentile = historyBuckets.length >= 5
    ? (historyBuckets.filter((v) => v <= intensity).length / historyBuckets.length) * 100
    : null;
  const vol = opts.realizedVolatility ?? null;
  const priced = windowRows.filter((r) => finite(r.price) && r.price! > 0);
  const priorPriced = clean.filter((r) => r.timestampMs < endMs - rollingWindowMs && finite(r.price) && r.price! > 0).at(-1);
  const anchorPrice = priced.length > 1 ? priced[0].price! : priorPriced?.price;
  const currentPrice = priced.at(-1)?.price;
  const displacement = anchorPrice !== undefined && anchorPrice > 0 && currentPrice !== undefined && vol !== null && vol > 0
    ? Math.abs(currentPrice - anchorPrice) / anchorPrice / vol
    : null;
  const cascadeState = percentile === null ? "NORMAL"
    : percentile >= cascadePercentile && displacement !== null && displacement >= 1 ? "CASCADE"
      : percentile >= elevatedPercentile ? "ELEVATED" : "NORMAL";
  return {
    longLiquidationVolumeUsd: longVol,
    shortLiquidationVolumeUsd: shortVol,
    imbalance,
    rollingIntensityUsd: intensity,
    abnormalPercentile: percentile,
    priceDisplacementVolNormalised: displacement,
    cascadeState,
    observation: makeObservation<number>({
      value: intensity, exchange: ctx.exchange, instrumentId: ctx.instrumentId, marketType: ctx.marketType,
      observationMs: last.timestampMs, receiveMs: ctx.receiveMs, referenceMs: ctx.asOfMs,
      maxAgeMs, method: opts.sourceMethod ?? "EXCHANGE_NATIVE",
    }),
  };
}

/** Aggregate data-quality status for every microstructure family used by scoring. */
export function summarizeMicrostructure(
  features: Omit<MicrostructureFeatures, "quality">,
): MicrostructureFeatures["quality"] {
  const entries: Array<[string, Observation<unknown> | undefined]> = [
    ["openInterest", features.openInterest?.observation],
    ["takerFlow", features.takerFlow?.observation],
    ["cvd", features.cvd?.observation],
    ["basis", features.basis?.observation],
    ["funding", features.funding?.observation],
    ["liquidationStress", features.liquidations?.observation],
  ];
  const rank: Record<string, number> = { OK: 0, UNSUPPORTED: 1, INCOMPLETE: 2, STALE: 3, INCONSISTENT: 4, INVALID: 5 };
  let worst: MicrostructureFeatures["quality"]["worstStatus"] = "OK";
  let maxAgeMs: number | null = null;
  const availableFamilies: string[] = [];
  const missingFamilies: string[] = [];
  const staleFamilies: string[] = [];
  for (const [name, obs] of entries) {
    if (!obs) { missingFamilies.push(name); continue; }
    if (obs.status === "OK") availableFamilies.push(name);
    else if (obs.missing || obs.status === "UNSUPPORTED") missingFamilies.push(name);
    else if (obs.stale || obs.status === "STALE") staleFamilies.push(name);
    if ((rank[obs.status] ?? 0) > (rank[worst] ?? 0)) worst = obs.status;
    if (obs.ageMs !== null) maxAgeMs = Math.max(maxAgeMs ?? 0, obs.ageMs);
  }
  return { availableFamilies, missingFamilies, staleFamilies, worstStatus: worst, maxAgeMs };
}

/** True when any used observation is stale, inconsistent, or beyond cross-source skew. */
export function microstructureVetoes(
  features: MicrostructureFeatures,
  thresholds = DEFAULT_FRESHNESS,
): string[] {
  const vetoes: string[] = [];
  const check = (name: string, obs: Observation<unknown> | undefined, applySkew = true) => {
    if (!obs || obs.missing) return;
    if (obs.status === "INCONSISTENT" || obs.status === "INVALID") vetoes.push(`${name}: ${obs.status}${obs.reason ? ` (${obs.reason})` : ""}`);
    else if (obs.stale || obs.status === "STALE") vetoes.push(`${name}: stale by ${obs.ageMs}ms`);
    if (applySkew && obs.ageMs !== null && obs.ageMs > thresholds.crossSourceSkewMs) vetoes.push(`${name}: cross-source age ${obs.ageMs}ms exceeds ${thresholds.crossSourceSkewMs}ms`);
  };
  check("openInterest", features.openInterest?.observation);
  check("takerFlow", features.takerFlow?.observation);
  check("cvd", features.cvd?.observation);
  check("basis", features.basis?.observation);
  // Funding settlements are 8h apart by design; freshness uses fundingMs,
  // not the synchronous cross-source skew limit.
  check("funding", features.funding?.observation, false);
  check("liquidationStress", features.liquidations?.observation);
  return vetoes;
}

export function buildMicrostructure(
  ctx: VenueContext,
  parts: {
    openInterest?: { history: readonly TimestampedValue[]; unit?: OpenInterestFeature["unit"]; windowsMs?: Record<string, number>; timeframeMs?: number };
    takerFlow?: { rows: readonly TradeSideRow[]; realizedVolatility?: number | null; rollingWindowsMs?: number[] };
    cvd?: { rows: readonly TradeSideRow[]; sessionStartMs?: number; maxGapMs?: number };
    basis?: Parameters<typeof computeBasis>[1];
    funding?: Parameters<typeof computeFundingFeature>[1];
    liquidations?: { rows: readonly LiquidationRow[]; realizedVolatility?: number | null };
  },
): MicrostructureFeatures {
  const core = {
    openInterest: parts.openInterest ? computeOpenInterest(ctx, parts.openInterest.history, parts.openInterest) : null,
    takerFlow: parts.takerFlow ? computeTakerFlow(ctx, parts.takerFlow.rows, parts.takerFlow) : null,
    cvd: parts.cvd ? computeCvd(ctx, parts.cvd.rows, parts.cvd) : null,
    basis: parts.basis ? computeBasis(ctx, parts.basis) : null,
    funding: parts.funding ? computeFundingFeature(ctx, parts.funding) : null,
    liquidations: parts.liquidations ? computeLiquidationFeature(ctx, parts.liquidations.rows, parts.liquidations) : null,
  };
  return { ...core, quality: summarizeMicrostructure(core) };
}
