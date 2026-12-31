/**
 * Execution assumptions shared by replay and the paper accounts.
 *
 * Percentages are percentages of notional, not fractions. A funding rate is a
 * fraction per eight-hour settlement (0.0001 = 0.01%). Positive funding cost
 * means the trader pays; a negative value is a rebate.
 */
import type { AppSettings } from "@/lib/config";

export type OrderType = "LIMIT" | "MARKET";
export type ExchangeFee = { makerPct: number; takerPct: number };

export type ExecutionConfig = {
  /** Optional per-exchange overrides. Missing exchanges use the defaults below. */
  feesByExchange?: Record<string, ExchangeFee>;
  defaultMakerFeePct?: number;
  defaultTakerFeePct?: number;
  /** Multiplier applied to slippage when volatility is above its reference. */
  slippageVolatilityMultiplier?: number;
  slippageSpreadMultiplier?: number;
  slippageReferenceVolatilityPct?: number;
  slippageReferenceSpreadPct?: number;
  /** A limit fill has its own slippage multiplier; 1 preserves the old model. */
  limitSlippageFactor?: number;
  fundingMode?: "HYBRID" | "HISTORICAL" | "ESTIMATED";
  /** Estimated cost per missing eight-hour funding window, in percent. */
  missingFundingWindowPct?: number;
};

/** Structural type: older stored settings need not contain `execution`. */
export type ExecutionSettings = Pick<AppSettings, "feeRatePct" | "slippagePct" | "fundingReservePct"> & {
  execution?: ExecutionConfig;
};

export type ExecutionContext = {
  exchange?: string;
  entryOrder?: OrderType;
  exitOrder?: OrderType;
  /** ATR as a percentage of price, or another measured volatility reading. */
  volatilityPct?: number;
  /** Side-specific readings prevent an exit candle from changing entry cost. */
  entryVolatilityPct?: number;
  exitVolatilityPct?: number;
  spreadPct?: number;
  entrySpreadPct?: number;
  exitSpreadPct?: number;
  referenceVolatilityPct?: number;
  referenceSpreadPct?: number;
  /** Actual or estimated funding cost for this position, in percent of entry notional. */
  fundingPct?: number;
  /** Provenance of the funding number; estimates must remain visible. */
  fundingSource?: "HISTORICAL" | "HYBRID" | "ESTIMATED";
  estimatedFundingWindows?: number;
  /** False when any expected settlement was estimated or conflicting. */
  fundingComplete?: boolean;
};

export type ExecutionCostQuote = {
  /** Total round-trip cost as a percentage of entry notional. */
  totalPct: number;
  feePct: number;
  slippagePct: number;
  fundingPct: number;
  entryFeePct: number;
  exitFeePct: number;
  entrySlippagePct: number;
  exitSlippagePct: number;
  fundingSource?: "HISTORICAL" | "HYBRID" | "ESTIMATED";
  estimatedFundingWindows?: number;
  fundingComplete?: boolean;
  /** How the live paper account obtained this quote; historical replay uses the funding fields above. */
  costBasis?: "PUBLICATION_SNAPSHOT" | "LEGACY_SNAPSHOT" | "LEGACY_SETTINGS";
};

const exchangeKey = (exchange?: string) => exchange?.trim().toUpperCase();
const positive = (v: number | undefined, fallback: number) =>
  v !== undefined && Number.isFinite(v) && v >= 0 ? v : fallback;
const finite = (v: number | undefined, fallback: number) =>
  v !== undefined && Number.isFinite(v) ? v : fallback;

/** Maker/limit and taker/market fee for one side of one exchange. */
export function feeRateFor(
  s: ExecutionSettings,
  exchange: string | undefined,
  order: OrderType,
): number {
  const key = exchangeKey(exchange);
  const own = key ? s.execution?.feesByExchange?.[key] : undefined;
  if (own) return positive(order === "LIMIT" ? own.makerPct : own.takerPct, s.feeRatePct);
  return positive(
    order === "LIMIT"
      ? s.execution?.defaultMakerFeePct
      : s.execution?.defaultTakerFeePct,
    s.feeRatePct,
  );
}

/**
 * Slippage rises above its reference volatility/spread. The multipliers are
 * configurable so an operator can choose a conservative or a neutral model.
 */
export function slippageRateFor(
  s: ExecutionSettings,
  context: ExecutionContext,
  order: OrderType,
): number {
  const execution = s.execution;
  const referenceVolatility = positive(
    context.referenceVolatilityPct,
    positive(execution?.slippageReferenceVolatilityPct, 0.5),
  );
  const referenceSpread = positive(
    context.referenceSpreadPct,
    positive(execution?.slippageReferenceSpreadPct, 0.08),
  );
  const volatility = context.volatilityPct;
  const spread = context.spreadPct;
  const volatilityPressure =
    volatility !== undefined && referenceVolatility > 0
      ? Math.max(0, volatility / referenceVolatility - 1)
      : 0;
  const spreadPressure =
    spread !== undefined && referenceSpread > 0
      ? Math.max(0, spread / referenceSpread - 1)
      : 0;
  const multiplier =
    1 +
    positive(execution?.slippageVolatilityMultiplier, 0) * volatilityPressure +
    positive(execution?.slippageSpreadMultiplier, 0) * spreadPressure;
  const orderFactor = order === "LIMIT" ? positive(execution?.limitSlippageFactor, 1) : 1;
  // A cap prevents a malformed volatility reading from producing a nonsensical
  // negative or unbounded cost while leaving normal operator settings intact.
  return (s.slippagePct * Math.min(10, Math.max(0, multiplier)) * orderFactor);
}

/** Full cost breakdown for one round trip. */
export function costBreakdown(
  s: ExecutionSettings,
  context: ExecutionContext = {},
): ExecutionCostQuote {
  const entryOrder = context.entryOrder ?? "LIMIT";
  const exitOrder = context.exitOrder ?? "MARKET";
  const entryFeePct = feeRateFor(s, context.exchange, entryOrder);
  const exitFeePct = feeRateFor(s, context.exchange, exitOrder);
  const entrySlippagePct = slippageRateFor(s, {
    ...context,
    volatilityPct: context.entryVolatilityPct ?? context.volatilityPct,
    spreadPct: context.entrySpreadPct ?? context.spreadPct,
  }, entryOrder);
  const exitSlippagePct = slippageRateFor(s, {
    ...context,
    volatilityPct: context.exitVolatilityPct ?? context.volatilityPct,
    spreadPct: context.exitSpreadPct ?? context.spreadPct,
  }, exitOrder);
  const feePct = entryFeePct + exitFeePct;
  const slippagePct = entrySlippagePct + exitSlippagePct;
  // Funding can be negative when a short receives a rebate; do not clamp it to
  // the non-negative fee helper above.
  const fundingPct = finite(context.fundingPct, s.fundingReservePct);
  return {
    totalPct: feePct + slippagePct + fundingPct,
    feePct,
    slippagePct,
    fundingPct,
    entryFeePct,
    exitFeePct,
    entrySlippagePct,
    exitSlippagePct,
    fundingSource: context.fundingSource,
    estimatedFundingWindows: context.estimatedFundingWindows,
    fundingComplete: context.fundingComplete,
  };
}

/**
 * Backwards-compatible round-trip percentage. With no execution context the
 * original formula is retained exactly; callers that provide an exchange,
 * order type, market measurement, or funding result use the full model.
 */
export function roundTripCostPct(s: ExecutionSettings, context?: ExecutionContext): number {
  if (!context || Object.keys(context).length === 0) {
    return 2 * (s.feeRatePct + s.slippagePct) + s.fundingReservePct;
  }
  return costBreakdown(s, context).totalPct;
}
