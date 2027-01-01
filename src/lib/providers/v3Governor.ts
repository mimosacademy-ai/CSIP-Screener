/**
 * Governed exchange HTTP transport (V3.1 P0-B).
 *
 * Single retry owner: `governedFetchJson` owns retries/backoff and calls the
 * low-level `fetchJson` with `retries: 0`, so no nested retry loop can amplify
 * a 418/429 ban. Admission, weighted budgets, in-flight limits, circuit state
 * and cooldowns come from `RequestGovernor`. Identical in-flight GET requests
 * are deduplicated with a bounded map.
 *
 * No credentials, headers or connection strings are logged.
 */
import { fetchJsonDirect, RateLimitedError, type FetchOptions, type GovernedHook } from "./http";
import { RequestGovernor, classifyFailure, type FailureClass, type GovernorConfig } from "@/lib/v3/rateGovernance";
import { BoundedCache } from "@/lib/v3/scannerPerformance";
import type { ExchangeId } from "@/lib/v3/types";

export type GovernedFetchOptions = FetchOptions & {
  exchange: ExchangeId;
  endpoint: string;
  /** Weighted request cost; default 1. */
  weight?: number;
  /** Maximum attempts by the governed layer (including the first); default 3. */
  maxAttempts?: number;
};

export type GovernorMetrics = {
  requests: number;
  retries: number;
  errors: number;
  deduplicated: number;
  blocked: number;
  latencySumMs: number;
  byStatus: Record<string, number>;
  byEndpoint: Record<string, { requests: number; weight: number; retries: number }>;
};

const shared = globalThis as typeof globalThis & {
  __v3Governor?: RequestGovernor;
  __v3GovernorMetrics?: GovernorMetrics;
  __v3GovernorInflight?: Map<string, Promise<unknown>>;
};

function governorConfigFromEnv(): Partial<GovernorConfig> {
  const venueBudget = Number(process.env.V3_GOVERNOR_VENUE_BUDGET);
  const maxInFlight = Number(process.env.V3_GOVERNOR_MAX_INFLIGHT);
  return {
    ...(Number.isFinite(venueBudget) && venueBudget > 0 ? { venueWeightPerMinute: venueBudget } : {}),
    ...(Number.isFinite(maxInFlight) && maxInFlight > 0 ? { maxInFlight: Math.floor(maxInFlight) } : {}),
  };
}

export function sharedGovernor(): RequestGovernor {
  return (shared.__v3Governor ??= new RequestGovernor(governorConfigFromEnv()));
}

export function configureGovernor(config: Partial<GovernorConfig>): RequestGovernor {
  shared.__v3Governor = new RequestGovernor({ ...governorConfigFromEnv(), ...config });
  return shared.__v3Governor;
}

export function governorMetrics(): GovernorMetrics {
  return (shared.__v3GovernorMetrics ??= {
    requests: 0, retries: 0, errors: 0, deduplicated: 0, blocked: 0,
    latencySumMs: 0, byStatus: {}, byEndpoint: {},
  });
}

const inflight = (): Map<string, Promise<unknown>> =>
  (shared.__v3GovernorInflight ??= new Map());

const inflightCache = new BoundedCache<string, boolean>({ ttlMs: 60_000, maxEntries: 512 });

/** Reset governor state and metrics (tests only). */
export function resetGovernor(): void {
  shared.__v3Governor = undefined;
  shared.__v3GovernorMetrics = undefined;
  shared.__v3GovernorInflight?.clear();
  inflightCache.clear();
}

const statusOf = (err: unknown): number | undefined => {
  // RateLimitedError exposes status=429 plus the original HTTP answer (418 on an IP ban).
  const answer = (err as { answer?: number })?.answer;
  if (err instanceof RateLimitedError) return answer ?? err.status;
  return (err as { status?: number })?.status;
};

const retryAfterOf = (err: unknown): number | null => {
  const retryAt = (err as { retryAt?: number })?.retryAt;
  if (typeof retryAt === "number" && Number.isFinite(retryAt)) return Math.max(0, retryAt - Date.now());
  const retryAfter = (err as { retryAfterMs?: number })?.retryAfterMs;
  return typeof retryAfter === "number" && Number.isFinite(retryAfter) ? retryAfter : null;
};

/** Map descriptive exchange endpoints to the configured per-endpoint budget buckets. */
const ENDPOINT_BUDGET_KEY: Record<string, string> = {
  depth: "book", orderbook: "book", bookTicker: "book",
  klines: "klines", kline: "klines", spotKline: "klines",
  ticker: "ticker", ticker24hr: "ticker", spotTicker24hr: "ticker", tickers: "ticker",
  fundingRate: "funding", premiumIndex: "funding", "funding/history": "funding",
  aggTrades: "trades", recentTrade: "trades",
  allForceOrders: "liquidations",
};

/** Perform one governed request with bounded transient-only retries. */
export async function governedFetchJson<T>(opts: GovernedFetchOptions): Promise<T> {
  const gov = sharedGovernor();
  const metrics = governorMetrics();
  const endpointKey = ENDPOINT_BUDGET_KEY[opts.endpoint] ?? opts.endpoint;
  const endpointMetric = (metrics.byEndpoint[opts.endpoint] ??= { requests: 0, weight: 0, retries: 0 });
  const url = new URL(opts.path, opts.host);
  for (const [k, v] of Object.entries(opts.query ?? {})) {
    if (v !== undefined && v !== null && v !== "") url.searchParams.set(k, String(v));
  }
  const dedupeKey = `${opts.exchange}|${opts.endpoint}|${url.toString()}`;

  // Deduplicate identical in-flight GETs without hiding rate-limit governance.
  const pending = inflight().get(dedupeKey);
  if (pending) {
    metrics.deduplicated++;
    return pending as Promise<T>;
  }

  const run = (async (): Promise<T> => {
    const weight = opts.weight ?? 1;
    const maxAttempts = Math.max(1, Math.min(5, opts.maxAttempts ?? 3));
    let lastErr: unknown;
    for (let attempt = 0; attempt < maxAttempts; attempt++) {
      const decision = gov.decide(opts.exchange, endpointKey, weight);
      if (!decision.allow) {
        metrics.blocked++;
        throw new RateLimitedError(opts.exchange, decision.retryAtMs, decision.classification === "IP_BAN_418" ? 418 : 429);
      }
      gov.begin(opts.exchange, endpointKey, weight);
      metrics.requests++;
      endpointMetric.requests++;
      endpointMetric.weight += weight;
      const start = Date.now();
      try {
        // Single retry owner: low-level fetchJson does no retries here.
        const result = await fetchJsonDirect<T>({ ...opts, retries: 0 });
        metrics.byStatus["200"] = (metrics.byStatus["200"] ?? 0) + 1;
        gov.complete(opts.exchange, { ok: true });
        return result;
      } catch (err) {
        const status = statusOf(err);
        const classification = classifyFailure(status, (err as Error)?.message ?? "", (err as Error)?.name === "AbortError");
        const retryAfterMs = retryAfterOf(err);
        metrics.errors++;
        metrics.byStatus[String(status ?? "NETWORK")] = (metrics.byStatus[String(status ?? "NETWORK")] ?? 0) + 1;
        lastErr = err;
        // Do not retry permanent errors or rate limits/bans (the circuit is open).
        const transient = classification === "SERVER_5XX" || classification === "TIMEOUT" || classification === "NETWORK";
        if (!transient || attempt === maxAttempts - 1) {
          gov.complete(opts.exchange, {
            ok: false, status, body: (err as Error)?.message ?? "",
            timedOut: (err as Error)?.name === "AbortError", retryAfterMs,
          });
          throw err;
        }
        // Keep weighted budget consumed but release the in-flight slot so the
        // single retry owner can back off without self-blocking on cooldown.
        gov.releaseInFlight(opts.exchange);
        metrics.retries++;
        endpointMetric.retries++;
        const backoff = gov.backoffMs(opts.exchange, classification, attempt + 1, retryAfterMs);
        await new Promise((resolve) => setTimeout(resolve, Math.min(2_000, backoff)));
      } finally {
        metrics.latencySumMs += Date.now() - start;
      }
    }
    throw lastErr ?? new Error("Governed fetch failed");
  })();

  inflight().set(dedupeKey, run);
  inflightCache.set(dedupeKey, true);
  try {
    return await run;
  } finally {
    inflight().delete(dedupeKey);
  }
}

/** Structured, secret-free provider health and governance diagnostics. */
export function governorDiagnostics() {
  const gov = sharedGovernor();
  const metrics = governorMetrics();
  const exchanges = ["BINANCE", "BYBIT", "OKX", "BITGET", "GATE", "PIONEX"];
  return {
    exchanges: Object.fromEntries(exchanges.map((e) => {
      const s = gov.state(e);
      return [e, {
        circuit: s.circuit, healthScore: gov.healthScore(e),
        cooldownUntilMs: s.cooldownUntilMs, lastFailure: s.lastFailure,
        weightUsed: s.weightUsed, successes: s.successes, failures: s.failures, bans: s.bans,
      }];
    })),
    metrics: {
      requests: metrics.requests, retries: metrics.retries, errors: metrics.errors,
      deduplicated: metrics.deduplicated, blocked: metrics.blocked,
      avgLatencyMs: metrics.requests ? Number((metrics.latencySumMs / metrics.requests).toFixed(2)) : 0,
      byStatus: { ...metrics.byStatus }, byEndpoint: { ...metrics.byEndpoint },
    },
  };
}

/** Hook point used by providers/http.ts when V3 governance is enabled globally. */
const hookGlobal = shared as typeof shared & { __v3FetchHookFn?: GovernedHook | null };
if (hookGlobal.__v3FetchHookFn === undefined) {
  hookGlobal.__v3FetchHookFn = process.env.V3_GOVERNOR_ENABLED === "1" ? governedFetchJson : null;
}
// Registered on globalThis so providers/http.ts has no static dependency and
// stays importable standalone (used by existing provider tests).
(globalThis as typeof globalThis & { __v3FetchHook?: () => GovernedHook | null }).__v3FetchHook =
  () => hookGlobal.__v3FetchHookFn ?? null;
export const setGovernedHook = (fn: GovernedHook | null) => { hookGlobal.__v3FetchHookFn = fn; };
export const getGovernedHook = (): GovernedHook | null => hookGlobal.__v3FetchHookFn ?? null;
