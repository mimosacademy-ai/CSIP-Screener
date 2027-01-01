/**
 * Provider registry, health checks and controlled fallback.
 *
 *  - Binance is the primary. The others are only probed while it cannot serve live data, in the
 *    order below, and nobody has to choose. A replacement that works is kept until it fails too.
 *  - An exchange that answers but gives no live price for a minute counts as failed.
 *    The primary is asked again every 30 seconds, unless it asked for a pause, and takes over after
 *    five minutes without a fault. Each time it drops out again within six hours that wait doubles.
 *  - Binance's data archive lags by up to a day, so it counts as "cannot serve live data".
 *  - Candles are stored with their provider and only read back for that same
 *    provider, so series from two exchanges are never blended.
 */
import { binancePaused, binanceRetryAt, binanceProvider, getBinanceHealth, probeBinance, setBinanceWsHealth, binanceTurnoverSource } from "./binance";
import { log, recordHealth } from "@/lib/health";
import { sleep } from "./http";
import { bitgetProvider, probeBitget } from "./bitget";
import { bybitProvider, probeBybit } from "./bybit";
import { gateProvider, probeGate } from "./gate";
import { okxProvider, probeOkx } from "./okx";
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
  /** When the primary dropped out, over the last six hours. */
  drops: number[];
  /** Set after one failed check of a primary that was working. Only a second one changes the exchange. */
  suspectedAt?: number | null;
  checkedAt: number;
};

/** First choice first, as in EXCHANGES. Pionex is last because it has no socket here. */
const ORDER: MarketProvider[] = [binanceProvider, bybitProvider, okxProvider, bitgetProvider, gateProvider, pionexProvider];
const primary = ORDER[0];

const globalForRegistry = globalThis as typeof globalThis & {
  __registryState?: RegistryState;
  __registryPending?: Promise<RegistryState>;
  __noPrices?: Map<string, number>;
};

function clearCandleCaches() {
  const g = globalThis as typeof globalThis & { __candleCache?: Map<string, unknown> };
  g.__candleCache?.clear();
}

type Probe = { status: "CONNECTED" | "DEGRADED" | "DISCONNECTED"; detail: string };

/** Exchanges that stopped giving live prices, and when. They are left alone for a while, even if their other data can be read. */
const SILENT = "It gave no live price for a minute";
const NO_PRICES_MS = 5 * 60_000;
const noPrices = () => (globalForRegistry.__noPrices ??= new Map());
export function reportNoPrices(id: string) {
  noPrices().set(id, Date.now());
  const state = globalForRegistry.__registryState;
  if (state?.active.id === id) state.checkedAt = 0; // looked at again with the next question
}

const ANSWERS: Record<string, () => Promise<void>> = { OKX: probeOkx, BITGET: probeBitget, GATE: probeGate };

async function probe(id: string, force = false): Promise<Probe> {
  if (Date.now() - (noPrices().get(id) ?? 0) < NO_PRICES_MS) return { status: "DISCONNECTED", detail: SILENT };
  if (ANSWERS[id]) {
    return ANSWERS[id]().then(
      (): Probe => ({ status: "CONNECTED", detail: "Public REST reachable" }),
      (e: Error): Probe => ({ status: "DISCONNECTED", detail: e.message.replace(/\s+/g, " ").slice(0, 160) }),
    );
  }
  if (id === "PIONEX") {
    const r = await probePionex();
    return r.ok ? { status: "CONNECTED", detail: "Public REST reachable" } : { status: "DISCONNECTED", detail: r.reason ?? "unreachable" };
  }
  if (id === "BINANCE") {
    const b = await probeBinance(force);
    if (b.mode === "REST") return { status: "CONNECTED", detail: "Futures REST reachable" };
    if (b.mode === "VISION") return { status: "DEGRADED", detail: `Futures REST unreachable: ${b.reason ?? "blocked"}` };
    return { status: "DISCONNECTED", detail: b.reason ?? "unreachable" };
  }
  const ok = await probeBybit();
  return ok ? { status: "CONNECTED", detail: "Public REST reachable" } : { status: "DISCONNECTED", detail: "unreachable" };
}

/** The exchange itself said no, so asking again at once cannot help. Anything else may be a hiccup of the network. */
export const isRefusal = (detail: string) => /HTTP (403|418|429|451)\b/.test(detail);
const RECHECK_MS = 10_000;
const CHECK_EVERY_MS = 30_000;
const DROPS_KEPT_MS = 6 * 3_600_000;
/** How long the primary has to stay up before it is used again. */
export const returnAfterMs = (drops: number) => Math.min(2 * 3_600_000, 5 * 60_000 * 2 ** Math.max(0, drops - 1));

async function build(): Promise<RegistryState> {
  const report = (p: MarketProvider, status: ProviderStatus, detail: string): ProviderReport => ({
    id: p.id,
    label: p.label,
    exchange: p.exchange,
    role: p.id === primary.id ? "PRIMARY" : "SECONDARY",
    status,
    detail,
    lastCheckedAt: Date.now(),
  });

  const previous = globalForRegistry.__registryState;
  const first = await probe(primary.id, Boolean(previous?.suspectedAt));
  const working = previous?.primary.id === primary.id && previous.active.id === primary.id && previous.activeStatus === "CONNECTED";
  if (working && first.status !== "CONNECTED" && !previous.suspectedAt && !isRefusal(first.detail)) {
    log("warn", "primary-suspected", { exchange: primary.id, detail: first.detail });
    const state: RegistryState = { ...previous, suspectedAt: Date.now(), checkedAt: Date.now() - CHECK_EVERY_MS + RECHECK_MS };
    globalForRegistry.__registryState = state;
    return state;
  }
  const reports = [report(primary, first.status, first.detail)];
  let active = primary;
  let activeStatus: ProviderStatus = first.status;
  let failover = false;

  const drops = (previous?.primary.id === primary.id ? previous.drops : []).filter((t) => Date.now() - t < DROPS_KEPT_MS);
  if (previous?.primary.id === primary.id && previous.activeStatus === "CONNECTED" && first.status !== "CONNECTED") drops.push(Date.now());
  const returnAfter = returnAfterMs(drops.length);
  // A primary that comes and goes must not switch the market under every signal, so it has to stay up for a while.
  const returning = first.status === "CONNECTED" && previous?.failover && previous.primary.id === primary.id;
  const primaryUpSince = returning ? (previous.primaryUpSince ?? Date.now()) : null;
  if (returning && Date.now() - (primaryUpSince as number) < returnAfter) {
    const still = await probe(previous.active.id);
    if (still.status !== "DISCONNECTED") {
      const state: RegistryState = { ...previous, primaryUpSince, drops, checkedAt: Date.now() };
      state.reports = previous.reports.map((r) => (r.id === primary.id ? { ...r, status: "CONNECTED", detail: `Back; used again after ${returnAfter / 60_000} minutes without a fault`, lastCheckedAt: Date.now() } : r));
      globalForRegistry.__registryState = state;
      return state;
    }
  }

  // A replacement that works is kept. Moving on to another one would only change the market under the open signals.
  const current = previous?.failover ? previous.active.id : null;
  for (const p of [...ORDER].sort((a, b) => Number(b.id === current) - Number(a.id === current))) {
    if (p.id === primary.id) continue;
    if (failover || activeStatus === "CONNECTED") {
      reports.push(report(p, "STANDBY", "Not needed right now"));
      continue;
    }
    let r = await probe(p.id);
    // One lost answer is no reason to leave the replacement in use for another market.
    if (r.status === "DISCONNECTED" && p.id === current && r.detail !== SILENT && !isRefusal(r.detail)) {
      await sleep(2000);
      r = await probe(p.id);
    }
    if (r.status === "DISCONNECTED") {
      reports.push(report(p, "DISCONNECTED", r.detail));
      continue;
    }
    active = p;
    activeStatus = "ACTIVE_FALLBACK";
    failover = true;
    reports.push(report(p, "ACTIVE_FALLBACK", `${primary.label} is unavailable; using this exchange. ${first.detail}`));
  }

  reports.sort((a, b) => ORDER.findIndex((p) => p.id === a.id) - ORDER.findIndex((p) => p.id === b.id));
  if (previous && previous.active.id !== active.id) clearCandleCaches();
  if (!previous || previous.active.id !== active.id || previous.activeStatus !== activeStatus) {
    void recordHealth("market-data", activeStatus === "CONNECTED" ? "OK" : activeStatus === "ACTIVE_FALLBACK" ? "DEGRADED" : "DOWN", `${active.id}: ${reports.find((r) => r.id === active.id)?.detail ?? ""}`, { from: previous?.active.id ?? null, to: active.id, reports });
  }
  const state: RegistryState = { active, activeStatus, primary, reports, failover, primaryUpSince: null, drops, checkedAt: Date.now() };
  globalForRegistry.__registryState = state;
  return state;
}

export async function getRegistry(): Promise<RegistryState> {
  const cached = globalForRegistry.__registryState;
  // A ban is known at once; waiting for the next check would only fail more requests.
  const lost = cached?.active.id === "BINANCE" && cached.activeStatus === "CONNECTED" && binancePaused();
  if (cached && !lost && Date.now() - cached.checkedAt < CHECK_EVERY_MS) return cached;
  // Concurrent scan workers share one probe instead of each starting their own.
  globalForRegistry.__registryPending ??= build().finally(() => {
    globalForRegistry.__registryPending = undefined;
  });
  return globalForRegistry.__registryPending;
}

/** The last known state, without asking anyone. */
export const registryNow = (): RegistryState | undefined => globalForRegistry.__registryState;

/** Why the first choice is not in use, and when it is asked again. Null while it is. */
export function primaryTrouble(reg: RegistryState | undefined = registryNow()): { exchange: string; detail: string; retryAt: number | null; upSince: number | null } | null {
  if (!reg?.failover) return null;
  return {
    exchange: reg.primary.id,
    detail: reg.reports.find((r) => r.id === reg.primary.id)?.detail ?? "",
    retryAt: reg.primary.id === "BINANCE" ? binanceRetryAt() : null,
    upSince: reg.primaryUpSince,
  };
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

/** V3.1 P0-A: attach real microstructure adapters to the public provider registry. */
import { attachV3Adapter, createBinanceV3Adapter, createBybitV3Adapter } from "./v3Exchange";
export const binanceV3Adapter = attachV3Adapter(binanceProvider, createBinanceV3Adapter());
export const bybitV3Adapter = attachV3Adapter(bybitProvider, createBybitV3Adapter());
export function v3AdapterFor(exchange: string) {
  if (exchange.toUpperCase() === "BINANCE") return binanceV3Adapter;
  if (exchange.toUpperCase() === "BYBIT") return bybitV3Adapter;
  return undefined;
}

export {
  binanceProvider, bybitProvider, okxProvider, bitgetProvider, gateProvider, pionexProvider, getBinanceHealth, probeBinance, probeBybit,
  clearCandleCaches, setBinanceWsHealth, binanceTurnoverSource,
};
