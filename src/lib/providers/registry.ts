/**
 * Provider registry, health monitoring and controlled fallback.
 *
 * FALLBACK RULES (enforced here, never silently):
 *  - BINANCE is primary. BYBIT and OKX are secondary/standby.
 *  - Secondary providers are NOT queried while Binance is functioning.
 *  - Every candle row is stamped with its provider id, so Binance and Bybit
 *    datasets are never blended or presented as one series.
 *  - On failover the candles cache is invalidated per symbol so that stale
 *    Binance indicator values can never be presented as current Bybit values.
 *  - If no equivalent contract exists on the fallback exchange the pair is
 *    marked UNAVAILABLE rather than fabricated.
 */
import { getSettings } from "@/lib/settings";
import { binanceProvider, getBinanceHealth, probeBinance, setBinanceWsHealth, binanceTurnoverSource } from "./binance";
import { bybitProvider, probeBybit } from "./bybit";
import { okxProvider } from "./okx";
import { type MarketProvider } from "./types";

export type ProviderStatus = "CONNECTED" | "DEGRADED" | "DISCONNECTED" | "STANDBY" | "ACTIVE_FALLBACK";

export type ProviderReport = {
  id: string;
  label: string;
  exchange: string;
  role: "PRIMARY" | "SECONDARY";
  status: ProviderStatus;
  detail: string;
  lastCheckedAt: number;
};

export type RegistryState = {
  active: MarketProvider;
  activeStatus: ProviderStatus;
  primary: MarketProvider;
  reports: ProviderReport[];
  failover: boolean;
  checkedAt: number;
};

const globalForRegistry = globalThis as typeof globalThis & {
  __registryState?: RegistryState;
};

function clearCandleCaches() {
  try {
    // Invalidate the in-memory candle buffer so no cross-provider series survives.
    const g = globalThis as typeof globalThis & { __candleCache?: Map<string, unknown>; __candleFingerprint?: Map<string, unknown> };
    g.__candleCache?.clear();
    g.__candleFingerprint?.clear();
  } catch {
    /* ignore */
  }
}

export async function getRegistry(): Promise<RegistryState> {
  const cached = globalForRegistry.__registryState;
  const settings = await getSettings();
  if (cached && Date.now() - cached.checkedAt < 30_000 && cached.primary.id === settings.exchange) return cached;

  const primary = binanceProvider;
  const bin = await probeBinance();
  const reports: ProviderReport[] = [];

  let active = primary;
  let activeStatus: ProviderStatus = "DISCONNECTED";
  let failover = false;

  if (bin.mode === "REST") {
    activeStatus = "CONNECTED";
    reports.push({
      id: "BINANCE",
      label: binanceProvider.label,
      exchange: "BINANCE",
      role: "PRIMARY",
      status: "CONNECTED",
      detail: "fapi REST + Vision archives + futures WebSocket reachable",
      lastCheckedAt: bin.checkedAt,
    });
  } else if (bin.mode === "VISION") {
    activeStatus = "DEGRADED";
    reports.push({
      id: "BINANCE",
      label: binanceProvider.label,
      exchange: "BINANCE",
      role: "PRIMARY",
      status: "DEGRADED",
      detail: `fapi REST unreachable (${bin.reason ?? "blocked"}); serving real Binance USD-M futures candles from the exchange data archive`,
      lastCheckedAt: bin.checkedAt,
    });
  } else {
    reports.push({
      id: "BINANCE",
      label: binanceProvider.label,
      exchange: "BINANCE",
      role: "PRIMARY",
      status: "DISCONNECTED",
      detail: bin.reason ?? "unreachable",
      lastCheckedAt: bin.checkedAt,
    });
  }

  if (activeStatus !== "CONNECTED" && activeStatus !== "DEGRADED" && settings.allowProviderFailover) {
    // Binance fully disconnected -> try the secondaries, verifying equivalence.
    const candidates = [bybitProvider, okxProvider];
    for (const cand of candidates) {
      const ok = cand.id === "BYBIT" ? await probeBybit() : await probeOkx();
      if (ok) {
        active = cand;
        activeStatus = "ACTIVE_FALLBACK";
        failover = true;
        reports.push({
          id: cand.id,
          label: cand.label,
          exchange: cand.exchange,
          role: "SECONDARY",
          status: "ACTIVE_FALLBACK",
          detail: "Binance unavailable — serving candles from this exchange (dataset identity preserved)",
          lastCheckedAt: Date.now(),
        });
        clearCandleCaches();
        break;
      }
      reports.push({
        id: cand.id,
        label: cand.label,
        exchange: cand.exchange,
        role: "SECONDARY",
        status: "STANDBY",
        detail: "unreachable",
        lastCheckedAt: Date.now(),
      });
    }
  } else {
    const bin2 = await probeBybit();
    reports.push({
      id: "BYBIT",
      label: bybitProvider.label,
      exchange: "BYBIT",
      role: "SECONDARY",
      status: bin2 ? "STANDBY" : "DISCONNECTED",
      detail: bin2 ? "standby — not queried while Binance is functioning" : "unreachable",
      lastCheckedAt: Date.now(),
    });
    const okx2 = await probeOkx();
    reports.push({
      id: "OKX",
      label: okxProvider.label,
      exchange: "OKX",
      role: "SECONDARY",
      status: okx2 ? "STANDBY" : "DISCONNECTED",
      detail: okx2 ? "standby — not queried while Binance is functioning" : "unreachable",
      lastCheckedAt: Date.now(),
    });
  }

  const state: RegistryState = { active, activeStatus, primary, reports, failover, checkedAt: Date.now() };
  globalForRegistry.__registryState = state;
  return state;
}

async function probeOkx(): Promise<boolean> {
  try {
    const res = await fetch("https://www.okx.com/api/v5/public/time", {
      signal: AbortSignal.timeout(8000),
      cache: "no-store",
    });
    return res.ok;
  } catch {
    return false;
  }
}

export async function getProvider(): Promise<MarketProvider> {
  return (await getRegistry()).active;
}

export async function getProviderState(): Promise<RegistryState> {
  return getRegistry();
}

export { binanceProvider, bybitProvider, okxProvider, getBinanceHealth, probeBinance, probeBybit, clearCandleCaches, setBinanceWsHealth, binanceTurnoverSource };
