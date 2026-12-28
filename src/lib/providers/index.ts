/**
 * Backwards-compatible re-export of the provider registry.
 * (Legacy modules import getProvider from "@/lib/providers".)
 */
export { getProvider, getProviderState, getRegistry, binanceProvider, bybitProvider, okxProvider, pionexProvider, getBinanceHealth, probeBinance, probeBybit, clearCandleCaches } from "./registry";
export type { RegistryState, ProviderReport, ProviderStatus } from "./registry";
export type { Candle, InstrumentInfo, Ticker, MarketProvider } from "./types";
export { providerError, isBlocked, intervalMs, validateCandles } from "./types";
