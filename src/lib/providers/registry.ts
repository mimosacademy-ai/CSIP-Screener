/**
 * Provider registry, health checks and controlled fallback.
 *
 *  - `settings.exchange` chooses the primary (Binance by default). The others are only
 *    probed when the primary cannot serve live data and `allowProviderFailover` is on.
 *    The primary is asked again every 30 seconds and takes over after five minutes without a fault.
 *  - Binance's data archive lags by up to a day, so it counts as "cannot serve live data".
 *  - Candles are stored with their provider and only read back for that same
 *    provider, so series from two exchanges are never blended.
 */
import { getSettings } from "@/lib/settings";
import { binanceProvider, getBinanceHealth, probeBinance, setBinanceWsHealth, binanceTurnoverSource } from "./binance";
import { recordHealth } from "@/lib/health";
import { bybitProvider, probeBybit } from "./bybit";
import { okxProvider } from "./okx";
import { pionexProvider, probePionex } from "./pionex";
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
  /** Since when a primary that failed has answered again. */
  primaryUpSince: number | null;
  checkedAt: number;
};

const ORDER: MarketProvider[] = [binanceProvider, bybitProvider, pionexProvider, okxProvider];

const globalForRegistry = globalThis as typeof globalThis & {
  __registryState?: RegistryState;
  __registryPending?: Promise<RegistryState>;
};

function clearCandleCaches() {
  const g = globalThis as typeof globalThis & { __candleCache?: Map<string, unknown> };
  g.__candleCache?.clear();
}

type Probe = { status: "CONNECTED" | "DEGRADED" | "DISCONNECTED"; detail: string };

async function probe(id: string): Promise<Probe> {
  if (id === "PIONEX") {
    const r = await probePionex();
    return r.ok ? { status: "CONNECTED", detail: "Public REST reachable" } : { status: "DISCONNECTED", detail: r.reason ?? "unreachable" };
  }
  if (id === "BINANCE") {
    const b = await probeBinance();
    if (b.mode === "REST") return { status: "CONNECTED", detail: "Futures REST reachable" };
    if (b.mode === "VISION") return { status: "DEGRADED", detail: `Futures REST unreachable (${b.reason ?? "blocked"}); using the data archive` };
    return { status: "DISCONNECTED", detail: b.reason ?? "unreachable" };
  }
  const ok = id === "BYBIT" ? await probeBybit() : await probeOkx();
  return ok ? { status: "CONNECTED", detail: "Public REST reachable" } : { status: "DISCONNECTED", detail: "unreachable" };
}

const RETURN_AFTER_MS = 5 * 60_000;

async function build(primaryId: string, allowFailover: boolean): Promise<RegistryState> {
  const primary = ORDER.find((p) => p.id === primaryId) ?? binanceProvider;
  const report = (p: MarketProvider, status: ProviderStatus, detail: string): ProviderReport => ({
    id: p.id,
    label: p.label,
    exchange: p.exchange,
    role: p.id === primary.id ? "PRIMARY" : "SECONDARY",
    status,
    detail,
    lastCheckedAt: Date.now(),
  });

  const first = await probe(primary.id);
  const reports = [report(primary, first.status, first.detail)];
  let active = primary;
  let activeStatus: ProviderStatus = first.status;
  let failover = false;

  const previous = globalForRegistry.__registryState;
  // A primary that comes and goes must not switch the market under every signal, so it has to stay up for a while.
  const returning = first.status === "CONNECTED" && previous?.failover && previous.primary.id === primary.id;
  const primaryUpSince = returning ? (previous.primaryUpSince ?? Date.now()) : null;
  if (returning && Date.now() - (primaryUpSince as number) < RETURN_AFTER_MS) {
    const still = await probe(previous.active.id);
    if (still.status !== "DISCONNECTED") {
      const state: RegistryState = { ...previous, primaryUpSince, checkedAt: Date.now() };
      state.reports = previous.reports.map((r) => (r.id === primary.id ? { ...r, status: "CONNECTED", detail: "Back; used again after five minutes without a fault", lastCheckedAt: Date.now() } : r));
      globalForRegistry.__registryState = state;
      return state;
    }
  }

  for (const p of ORDER) {
    if (p.id === primary.id) continue;
    if (failover || activeStatus === "CONNECTED" || !allowFailover || !p.getFlow) {
      reports.push(report(p, "STANDBY", !p.getFlow ? "No order book here, so it is never used as a replacement" : !allowFailover ? "Failover is off" : "Not needed right now"));
      continue;
    }
    const r = await probe(p.id);
    if (r.status === "DISCONNECTED") {
      reports.push(report(p, "DISCONNECTED", r.detail));
      continue;
    }
    active = p;
    activeStatus = "ACTIVE_FALLBACK";
    failover = true;
    reports.push(report(p, "ACTIVE_FALLBACK", `${primary.label} is unavailable; using this exchange`));
  }

  if (previous && previous.active.id !== active.id) clearCandleCaches();
  if (!previous || previous.active.id !== active.id || previous.activeStatus !== activeStatus) {
    void recordHealth("market-data", activeStatus === "CONNECTED" ? "OK" : activeStatus === "ACTIVE_FALLBACK" ? "DEGRADED" : "DOWN", `${active.id}: ${reports.find((r) => r.id === active.id)?.detail ?? ""}`, { from: previous?.active.id ?? null, to: active.id, reports });
  }
  const state: RegistryState = { active, activeStatus, primary, reports, failover, primaryUpSince: null, checkedAt: Date.now() };
  globalForRegistry.__registryState = state;
  return state;
}

export async function getRegistry(): Promise<RegistryState> {
  const settings = await getSettings();
  const cached = globalForRegistry.__registryState;
  if (cached && Date.now() - cached.checkedAt < 30_000 && cached.primary.id === settings.exchange) return cached;
  // Concurrent scan workers share one probe instead of each starting their own.
  globalForRegistry.__registryPending ??= build(settings.exchange, settings.allowProviderFailover).finally(() => {
    globalForRegistry.__registryPending = undefined;
  });
  return globalForRegistry.__registryPending;
}

async function probeOkx(): Promise<boolean> {
  try {
    const res = await fetch("https://www.okx.com/api/v5/public/time", { signal: AbortSignal.timeout(8000), cache: "no-store" });
    return res.ok;
  } catch {
    return false;
  }
}

export async function getProvider(): Promise<MarketProvider> {
  return (await getRegistry()).active;
}

export function providerById(id: string): MarketProvider | undefined {
  return ORDER.find((p) => p.id === id);
}

export async function getProviderState(): Promise<RegistryState> {
  return getRegistry();
}

export {
  binanceProvider, bybitProvider, okxProvider, pionexProvider, getBinanceHealth, probeBinance, probeBybit,
  clearCandleCaches, setBinanceWsHealth, binanceTurnoverSource,
};
