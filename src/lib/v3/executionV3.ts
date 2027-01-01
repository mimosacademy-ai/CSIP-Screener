/**
 * Dynamic execution cost model (V3 P0 §3.2).
 *
 * Slippage is a function of observed spread, multi-level book depth, order
 * notional relative to depth, volatility, liquidity tier, adverse selection,
 * stop-market gap risk and exit urgency — never a fixed percentage independent
 * of market conditions. OHLC candles cannot establish queue position or
 * intrabar tick order, so every number is explicitly labelled as observed,
 * calibrated or fallback.
 */
import { clamp, finite, type ExchangeId } from "./types";
import { classifyOrder, feeFor, isTakerOrder, type FeeQuote, type OrderClassification, type VenueFeeSchedule } from "./fees";

export type BookLevel = { price: number; size: number };
export type OrderBookSnapshot = {
  bids: BookLevel[];
  asks: BookLevel[];
  observationMs: number | null;
  exchange: ExchangeId;
  instrumentId: string;
};

export type ExecutionModelConfig = {
  /** Square-root impact coefficient on participation rate. */
  impactCoefficient: number;
  /** Adverse-selection surcharge per unit of volatility pressure. */
  adverseSelectionCoefficient: number;
  /** Extra slippage for stop-market triggers, in percent of notional. */
  stopGapBasePct: number;
  /** Multiplier of volatility for additional stop-gap risk. */
  stopGapVolatilityMultiplier: number;
  /** Fraction of spread captured when crossing the book. */
  spreadCapture: number;
  /** Maximum slippage per leg, in percent of notional. */
  maxLegSlippagePct: number;
  /** Participation threshold above which partial fills become likely. */
  partialFillParticipation: number;
};

export const DEFAULT_EXECUTION_MODEL: ExecutionModelConfig = {
  impactCoefficient: 0.25,
  adverseSelectionCoefficient: 0.02,
  stopGapBasePct: 0.03,
  stopGapVolatilityMultiplier: 0.06,
  spreadCapture: 0.5,
  maxLegSlippagePct: 2,
  partialFillParticipation: 0.25,
};

export type LiquidityTier = "DEEP" | "NORMAL" | "THIN" | "ILLIQUID" | "UNKNOWN";

export function liquidityTier(depthWithinBandUsd: number | null): LiquidityTier {
  if (depthWithinBandUsd === null || !finite(depthWithinBandUsd)) return "UNKNOWN";
  if (depthWithinBandUsd >= 500_000) return "DEEP";
  if (depthWithinBandUsd >= 100_000) return "NORMAL";
  if (depthWithinBandUsd >= 25_000) return "THIN";
  return "ILLIQUID";
}

/** Walk the book to fill `notionalUsd`, returning VWAP and consumed levels. */
export function walkBook(
  levels: readonly BookLevel[],
  notionalUsd: number,
  bandPct = 0.005,
): { vwap: number | null; filledUsd: number; consumedLevels: number; depthWithinBandUsd: number } {
  const sorted = [...levels].filter((l) => finite(l.price) && l.price > 0 && finite(l.size) && l.size > 0)
    .sort((a, b) => a.price - b.price);
  const reference = sorted[0]?.price ?? null;
  if (reference === null || !(notionalUsd > 0)) return { vwap: null, filledUsd: 0, consumedLevels: 0, depthWithinBandUsd: 0 };
  const band = reference * (bandPct / 100);
  let remaining = notionalUsd;
  let cost = 0;
  let filled = 0;
  let consumed = 0;
  let depthWithinBand = 0;
  for (const level of sorted) {
    const levelUsd = level.price * level.size;
    if (Math.abs(level.price - reference) <= band) depthWithinBand += levelUsd;
    if (remaining <= 0) continue;
    const take = Math.min(levelUsd, remaining);
    cost += take * level.price;
    filled += take;
    remaining -= take;
    consumed++;
  }
  return { vwap: filled > 0 ? cost / filled : null, filledUsd: filled, consumedLevels: consumed, depthWithinBandUsd: depthWithinBand };
}

export type ExecutionLegInput = {
  exchange: ExchangeId;
  instrumentId: string;
  side: "BUY" | "SELL";
  notionalUsd: number;
  referencePrice: number;
  rawType: "LIMIT" | "MARKET" | "STOP_MARKET" | "STOP_LIMIT";
  crossesSpread?: boolean;
  reduceOnly?: boolean;
  book?: OrderBookSnapshot | null;
  spreadPct?: number | null;
  volatilityPct?: number | null;
  referenceVolatilityPct?: number;
  exitUrgency?: "NORMAL" | "URGENT" | "PANIC";
  feeSchedule?: VenueFeeSchedule;
  feeTierId?: string | null;
  rejectUnknownFees?: boolean;
  config?: ExecutionModelConfig;
  /** Reference time for data-age checks. */
  atMs?: number;
  maxBookAgeMs?: number;
};

export type ExecutionLegQuote = {
  classification: OrderClassification;
  fee: FeeQuote;
  /** Slippage in percent of notional, excluding fees. */
  slippagePct: number;
  spreadPct: number | null;
  depthWithinBandUsd: number | null;
  liquidityTier: LiquidityTier;
  participationRate: number | null;
  /** Expected fill fraction (0..1); <1 indicates expected partial fill. */
  expectedFillFraction: number;
  stopGapPct: number;
  adverseSelectionPct: number;
  marketImpactPct: number;
  provenance: "OBSERVED_BOOK" | "CALIBRATED" | "FALLBACK";
  warnings: string[];
};

/**
 * Compute one execution leg. Fallback slippage uses a conservative calibrated
 * floor when the order book is absent (e.g. OHLC-only replay).
 */
export function quoteExecutionLeg(input: ExecutionLegInput): ExecutionLegQuote {
  const cfg = input.config ?? DEFAULT_EXECUTION_MODEL;
  const warnings: string[] = [];
  const classification = classifyOrder({
    rawType: input.rawType,
    crossesSpread: input.crossesSpread ?? input.rawType !== "LIMIT",
    stopTriggered: input.rawType.startsWith("STOP"),
    reduceOnly: input.reduceOnly,
  }).classification;
  const fee = feeFor(input.feeSchedule, {
    exchange: input.exchange, instrumentId: input.instrumentId,
    classification, tierId: input.feeTierId, rejectUnknown: input.rejectUnknownFees,
  });
  if (fee.provenance !== "ACTUAL") warnings.push(fee.reason ?? "Fee basis not confirmed");

  const book = input.book ?? null;
  const maxBookAgeMs = input.maxBookAgeMs ?? 30_000;
  const bookFresh = Boolean(book && book.observationMs !== null
    && (input.atMs === undefined || input.atMs - book.observationMs! <= maxBookAgeMs));
  if (book && !bookFresh) warnings.push("Order book snapshot is stale; falling back to calibrated model");
  const usableBook = bookFresh ? book : null;

  const sideLevels = usableBook ? (input.side === "BUY" ? usableBook.asks : usableBook.bids) : [];
  const bid = usableBook?.bids.filter((l) => l.price > 0).reduce((a, l) => Math.max(a, l.price), 0) || null;
  const ask = usableBook?.asks.filter((l) => l.price > 0).reduce((a, l) => Math.min(a || Infinity, l.price), Infinity);
  const askPx = ask !== null && Number.isFinite(ask) ? ask : null;
  const spreadPct = input.spreadPct ?? (bid && askPx ? ((askPx - bid) / ((askPx + bid) / 2)) * 100 : null);
  const top = usableBook ? walkBook(sideLevels, input.notionalUsd, 0.5) : null;
  const depthUsd = top?.depthWithinBandUsd ?? null;
  const tier = liquidityTier(depthUsd);
  const referencePrice = input.referencePrice > 0 ? input.referencePrice : (bid ?? askPx ?? 0);
  const participation = depthUsd !== null && depthUsd > 0 ? input.notionalUsd / depthUsd : null;

  const vol = finite(input.volatilityPct) && input.volatilityPct! >= 0
    ? input.volatilityPct! : null;
  const volPressure = vol !== null && input.referenceVolatilityPct && input.referenceVolatilityPct > 0
    ? Math.max(0, vol / input.referenceVolatilityPct - 1) : 0;

  let spreadCostPct = 0;
  let impactPct = 0;
  let expectedFillFraction = 1;
  let provenance: ExecutionLegQuote["provenance"] = "FALLBACK";

  if (usableBook && top?.vwap && spreadPct !== null) {
    provenance = "OBSERVED_BOOK";
    // VWAP deviation from the reference mid/top, plus half-spread for crossing.
    const anchor = input.side === "BUY" ? (askPx ?? top.vwap) : (bid ?? top.vwap);
    spreadCostPct = anchor > 0 ? Math.max(0, (Math.abs(top.vwap - anchor) / anchor) * 100) : 0;
    if (isTakerOrder(classification)) spreadCostPct += (spreadPct * cfg.spreadCapture);
    if (participation !== null) {
      impactPct = cfg.impactCoefficient * Math.sqrt(Math.max(0, participation)) * (1 + volPressure) * (spreadPct ?? 0.05);
      if (participation > cfg.partialFillParticipation) {
        expectedFillFraction = clamp(1 - (participation - cfg.partialFillParticipation) * 0.5, 0.25, 1);
        warnings.push(`Order notional is ${(participation * 100).toFixed(0)}% of book depth; partial fill expected`);
      }
    }
    if (top.filledUsd < input.notionalUsd) {
      expectedFillFraction = Math.min(expectedFillFraction, input.notionalUsd > 0 ? top.filledUsd / input.notionalUsd : 1);
      warnings.push("Book depth exhausted before full fill");
    }
  } else {
    warnings.push("No fresh order book; using conservative calibrated slippage floor");
    const baseSpread = spreadPct ?? 0.08;
    spreadCostPct = isTakerOrder(classification) ? baseSpread * cfg.spreadCapture : baseSpread * 0.1;
    const liquidityPremium = tier === "ILLIQUID" ? 0.15 : tier === "THIN" ? 0.05 : 0;
    impactPct = cfg.impactCoefficient * (0.2 + liquidityPremium) * (1 + volPressure);
    provenance = spreadPct !== null ? "CALIBRATED" : "FALLBACK";
  }

  const urgencyFactor = input.exitUrgency === "PANIC" ? 2 : input.exitUrgency === "URGENT" ? 1.4 : 1;
  const stopGapPct = classification === "STOP_MARKET" || classification === "STOP_LIMIT"
    ? (cfg.stopGapBasePct + cfg.stopGapVolatilityMultiplier * (vol ?? 1)) * urgencyFactor
    : 0;
  const adverseSelectionPct = isTakerOrder(classification) ? cfg.adverseSelectionCoefficient * volPressure * urgencyFactor : 0;
  // Passive resting limits are charged spread only if they are expected to take
  // liquidity; a non-crossing limit pays no spread capture.
  const slippagePct = clamp(
    (spreadCostPct + impactPct + stopGapPct + adverseSelectionPct) * urgencyFactor,
    0, cfg.maxLegSlippagePct,
  );
  if (slippagePct >= cfg.maxLegSlippagePct) warnings.push("Slippage capped at model maximum; quote may understate tail risk");

  return {
    classification, fee, slippagePct: Number(slippagePct.toFixed(6)),
    spreadPct, depthWithinBandUsd: depthUsd, liquidityTier: tier,
    participationRate: participation, expectedFillFraction: Number(expectedFillFraction.toFixed(4)),
    stopGapPct: Number(stopGapPct.toFixed(6)),
    adverseSelectionPct: Number(adverseSelectionPct.toFixed(6)),
    marketImpactPct: Number(impactPct.toFixed(6)),
    provenance, warnings,
  };
}

/** Aggregate entry + exit legs into a cost breakdown compatible with ExecutionCostQuote. */
export function roundTripExecutionQuote(entry: ExecutionLegQuote, exit: ExecutionLegQuote, fundingPct: number) {
  const entryFeePct = entry.fee.ratePct;
  const exitFeePct = exit.fee.ratePct;
  const feePct = entryFeePct + exitFeePct;
  const slippagePct = entry.slippagePct + exit.slippagePct;
  return {
    totalPct: Number((feePct + slippagePct + fundingPct).toFixed(8)),
    feePct: Number(feePct.toFixed(8)),
    slippagePct: Number(slippagePct.toFixed(8)),
    fundingPct,
    entryFeePct, exitFeePct,
    entrySlippagePct: entry.slippagePct, exitSlippagePct: exit.slippagePct,
    provenance: entry.provenance === "OBSERVED_BOOK" && exit.provenance === "OBSERVED_BOOK" ? "OBSERVED_BOOK"
      : entry.provenance === "FALLBACK" || exit.provenance === "FALLBACK" ? "FALLBACK" : "CALIBRATED",
    warnings: [...new Set([...entry.warnings, ...exit.warnings])],
  };
}
