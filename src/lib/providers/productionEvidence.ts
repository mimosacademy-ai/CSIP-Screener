import type { MarketProvider } from "./types";
import { binanceV3Observations, bybitV3Observations, type AggressorFlowResult, type LiquidationResult, type OpenInterestResult } from "./v3Exchange";

export type ProductionVenueEvidence = {
  origin: "LIVE_PROVIDER" | "RECORDED_PROVIDER" | "SYNTHETIC_FIXTURE";
  openInterest: OpenInterestResult | null;
  aggressorFlow: AggressorFlowResult | null;
  liquidations: LiquidationResult | null;
};

const pending = new Map<string, Promise<ProductionVenueEvidence>>();

async function readObservation<T>(read: () => Promise<T> | undefined): Promise<T | null> {
  try { return await read() ?? null; } catch { return null; }
}

/** One snapshot per in-flight venue/contract; constituent feeds fail independently. */
export function loadProductionVenueEvidence({ exchange, symbol }: { exchange: string; symbol: string }): Promise<ProductionVenueEvidence> {
  const key = `${exchange}:${symbol}`;
  const inFlight = pending.get(key);
  if (inFlight) return inFlight;
  const adapter = /^[A-Z0-9]{2,28}USDT$/.test(symbol)
    ? exchange === "BINANCE" ? binanceV3Observations : exchange === "BYBIT" ? bybitV3Observations : undefined
    : undefined;
  const task = readProductionVenueEvidence(adapter, symbol, "LIVE_PROVIDER").finally(() => pending.delete(key));
  pending.set(key, task);
  return task;
}

/** Collector used by the live loader and fixture transports (callers must label the origin). */
export async function readProductionVenueEvidence(
  adapter: Pick<MarketProvider, "getOpenInterestObservation" | "getAggressorFlowObservation" | "getLiquidationObservation"> | undefined,
  symbol: string,
  origin: ProductionVenueEvidence["origin"],
): Promise<ProductionVenueEvidence> {
  // Start a cold stream immediately, but capture its buffer only after REST requests finish.
  const args = { symbol };
  const start = readObservation(() => adapter?.getLiquidationObservation?.(args));
  const [openInterest, aggressorFlow] = await Promise.all([
    readObservation(() => adapter?.getOpenInterestObservation?.({ ...args, limit: 4 })),
    readObservation(() => adapter?.getAggressorFlowObservation?.({ ...args, limit: 500 })),
  ]);
  await start;
  const liquidations = await readObservation(() => adapter?.getLiquidationObservation?.(args));
  return { origin, openInterest, aggressorFlow, liquidations };
}
