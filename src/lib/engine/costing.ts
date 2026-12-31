/** Shared cost construction for historical replay and its chance comparison. */
import type { AppSettings, Direction } from "@/lib/config";
import { isNum, type CandleLike } from "@/lib/indicators/core";
import { costBreakdown, type ExecutionContext, type ExecutionCostQuote, type OrderType } from "./execution";
import { fundingCostForMode, type FundingEvent } from "./funding";
import type { PriceBar, TradePlan, TradeState } from "./trade";

export type ReplayCostOptions = {
  settings: AppSettings;
  candles: CandleLike[];
  atr: number[];
  symbol?: string;
  exchange?: string;
  execution?: ExecutionContext;
  funding?: FundingEvent[];
  entryOrder?: OrderType;
  exitOrder?: OrderType;
};

export type ReplayCostFor = (
  plan: TradePlan,
  bar: PriceBar,
  state: TradeState,
  signalIndex?: number,
) => ExecutionCostQuote;

/**
 * Builds the quote used at the close of a trade. The signal candle supplies the
 * entry volatility reading; the exit candle supplies the exit reading. A gap or
 * time exit at the open uses the preceding closed candle instead.
 */
export function makeReplayCost({
  settings: s,
  candles,
  atr,
  symbol,
  exchange,
  execution = {},
  funding,
  entryOrder = "LIMIT",
  exitOrder = "MARKET",
}: ReplayCostOptions): ReplayCostFor {
  const barIndex = new Map(candles.map((c, i) => [c.openTimeMs, i] as const));
  const closeIndex = new Map(candles.map((c, i) => [c.closeTimeMs, i] as const));
  const expectedExchange = (execution.exchange ?? exchange ?? "").toUpperCase();
  const relevantFunding = (funding ?? []).filter((event) =>
    (!event.symbol || !symbol || event.symbol === symbol) &&
    (!event.exchange || !expectedExchange || event.exchange.toUpperCase() === expectedExchange),
  );
  const volatilityAt = (index: number | undefined): number | undefined => {
    if (index === undefined || index < 0 || !isNum(atr[index]) || !(candles[index]?.close > 0)) return undefined;
    return (atr[index] / candles[index].close) * 100;
  };

  return (plan, bar, state, explicitSignalIndex) => {
    const direction: Direction = plan.direction;
    const from = state.filledMs ?? plan.confirmedMs;
    const to = state.closedMs ?? bar.closeMs;
    const mode = s.execution?.fundingMode ?? "HYBRID";
    const missingWindowPct = s.execution?.missingFundingWindowPct ?? s.fundingReservePct;
    // Each mode has a different provenance contract. ESTIMATED never uses
    // observed rates, and HISTORICAL never fills a gap with an estimate.
    const details = fundingCostForMode(direction, relevantFunding, from, to, {
      mode, fallbackPct: s.fundingReservePct, missingFundingWindowPct: missingWindowPct,
    });
    const k = barIndex.get(bar.openMs);
    const signalIndex = explicitSignalIndex ?? closeIndex.get(plan.confirmedMs - 1);
    const exitIndex = state.closedMs === bar.openMs ? (k === undefined ? undefined : k - 1) : k;
    return costBreakdown(s, {
      ...execution,
      exchange: execution.exchange ?? exchange,
      entryOrder: execution.entryOrder ?? entryOrder,
      exitOrder: execution.exitOrder ?? exitOrder,
      volatilityPct: execution.volatilityPct,
      entryVolatilityPct: execution.entryVolatilityPct ?? volatilityAt(signalIndex),
      exitVolatilityPct: execution.exitVolatilityPct ?? volatilityAt(exitIndex),
      spreadPct: execution.spreadPct,
      entrySpreadPct: execution.entrySpreadPct,
      exitSpreadPct: execution.exitSpreadPct,
      fundingPct: details.costPct,
      fundingSource: details.source,
      estimatedFundingWindows: details.estimatedWindows,
      fundingComplete: details.complete,
    });
  };
}
