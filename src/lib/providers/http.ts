/** Minimal JSON HTTP client with token-bucket rate limiting, retries, timeouts and pauses the exchange asks for. */

import { counters } from "@/lib/metrics";

type Bucket = { tokens: number; last: number; max: number; refilPerSec: number };
// Next.js loads this module once per bundle. The exchange counts all of them together, so they share one record.
const shared = globalThis as typeof globalThis & { __httpBuckets?: Map<string, Bucket>; __httpLimits?: Map<string, Limit>; __httpMemory?: LimitMemory };
const buckets = (shared.__httpBuckets ??= new Map());

function bucket(key: string, max: number, refilPerSec: number): Bucket {
  let b = buckets.get(key);
  if (!b) {
    b = { tokens: max, last: Date.now(), max, refilPerSec };
    buckets.set(key, b);
  }
  return b;
}

async function takeToken(key: string, max: number, refilPerSec: number) {
  const b = bucket(key, max, refilPerSec);
  // spin-wait loop (small waits only, keeps ordering simple)
  for (let i = 0; i < 6000; i++) {
    const now = Date.now();
    b.tokens = Math.min(b.max, b.tokens + ((now - b.last) / 1000) * b.refilPerSec);
    b.last = now;
    if (b.tokens >= 1) {
      b.tokens -= 1;
      return;
    }
    await sleep(25);
  }
  throw new Error(`Rate limiter timeout for ${key}`);
}

/**
 * What an exchange said about its request limit. It counts per IP address, so every
 * host of one exchange shares an entry. Asking again during a ban makes the ban longer.
 */
type Limit = { pausedUntil: number; hits: number; used: number; usedAt: number; status?: number };
const limits = (shared.__httpLimits ??= new Map());

function limitOf(group: string): Limit {
  let l = limits.get(group);
  if (!l) limits.set(group, (l = { pausedUntil: 0, hits: 0, used: 0, usedAt: 0 }));
  return l;
}

/**
 * Where pauses are kept while the app is not running. Without it every start of the server
 * asks an exchange that has banned its address, which is what a ban forbids.
 */
export type Pause = { until: number; status: number };
type LimitMemory = { load: () => Promise<Record<string, Pause>>; save: (pauses: Record<string, Pause>) => Promise<void>; loading?: Promise<void> };
export function rememberPauses(load: LimitMemory["load"], save: LimitMemory["save"]) {
  shared.__httpMemory ??= { load, save };
}

function recalled(): Promise<void> | undefined {
  const m = shared.__httpMemory;
  if (!m) return undefined;
  m.loading ??= m.load().then(
    (kept) => {
      for (const [group, p] of Object.entries(kept)) {
        const l = limitOf(group);
        if (p.until > Math.max(l.pausedUntil, Date.now())) Object.assign(l, { pausedUntil: p.until, status: p.status });
      }
    },
    () => {
      m.loading = undefined; // asked again with the next request
    },
  );
  return m.loading;
}

function keepPauses() {
  const now = Date.now();
  // Short pauses are over before a restart would be.
  const long = [...limits].filter(([, l]) => l.pausedUntil - now > WAIT_OUT_MS).map(([group, l]) => [group, { until: l.pausedUntil, status: l.status ?? 429 }]);
  void shared.__httpMemory?.save(Object.fromEntries(long)).catch(() => undefined);
}

/** When requests to this exchange may start again; null when they may now. */
export const pausedUntil = (group: string): number | null => (isPaused(group) ? (limits.get(group)?.pausedUntil ?? null) : null);

/** No request was sent, or it was refused, because the exchange asked for a pause. */
export class RateLimitedError extends Error {
  readonly status = 429;
  constructor(readonly group: string, readonly retryAt: number, readonly answer = 429) {
    super(`Paused until ${new Date(retryAt).toISOString().slice(0, 19).replace("T", " ")} UTC: ${group} answered HTTP ${answer}, ${answer === 418 ? "this server's IP address is banned for too many requests" : "too many requests from this server's IP address"}`);
  }
}

/** A pause up to this long is waited out; a longer one fails at once so that another exchange can take over. */
const WAIT_OUT_MS = 10_000;
/** Binance allows a request weight of 2,400 a minute. The rest is left for others behind the same address. */
const MAX_WEIGHT_PER_MINUTE = 1_700;
const MAX_PAUSE_MS = 3 * 86_400_000;

/** How long to stay away after this answer; null when it is not about request limits. */
export function pauseFor(status: number, retryAfter: string | null, body: string, hits: number, now = Date.now()): number | null {
  const tooFrequent = status === 403 && /too frequent/i.test(body); // Bybit
  if (status !== 418 && status !== 429 && !tooFrequent) return null;
  const until = Number(/banned until (\d{13})/.exec(body)?.[1] ?? NaN) - now;
  const headerDelay = retryAfter === null ? 0 : Number.isFinite(Number(retryAfter))
    ? Number(retryAfter) * 1000 : Date.parse(retryAfter) - now;
  const asked = Math.max(0, Number.isFinite(headerDelay) ? headerDelay : 0, until > 0 ? until : 0);
  const usual = tooFrequent ? 10 * 60_000 : status === 418 ? 5 * 60_000 : Math.min(5 * 60_000, 5_000 * 2 ** hits);
  return Math.min(MAX_PAUSE_MS, asked > 0 ? asked + 1_000 : usual);
}

/** Waits for the limit of this exchange, or throws when the wait would be long. */
async function respectLimit(group: string) {
  const l = limitOf(group);
  const minute = Math.floor(Date.now() / 60_000);
  if (l.used >= MAX_WEIGHT_PER_MINUTE && l.usedAt === minute) await sleep((minute + 1) * 60_000 - Date.now() + Math.random() * 500);
  const wait = l.pausedUntil - Date.now();
  if (wait > WAIT_OUT_MS) throw new RateLimitedError(group, l.pausedUntil, l.status);
  if (wait > 0) await sleep(wait);
}

/** True while nothing can be sent to this exchange for longer than a request would wait. */
export const isPaused = (group: string) => (limits.get(group)?.pausedUntil ?? 0) - Date.now() > WAIT_OUT_MS;

/** For tests. */
export const resetLimits = () => limits.clear();

export function sleep(ms: number) {
  return new Promise<void>((r) => setTimeout(r, ms));
}

export type FetchOptions = {
  /** V3.1: originating venue, used by the governed transport layer. */
  exchange?: string;
  /** V3.1: endpoint identity for per-endpoint weighted budgets. */
  endpoint?: string;
  /** V3.1: weighted request cost for the governed transport layer. */
  weight?: number;
  host: string;
  /** Hosts that share one request limit share a name. The host itself by default. */
  limitGroup?: string;
  path: string;
  query?: Record<string, string | number | undefined>;
  rateLimitPerSecond?: number;
  burst?: number;
  timeoutMs?: number;
  retries?: number;
};

export async function fetchJsonDirect<T>(opts: FetchOptions): Promise<T> {
  const perSec = opts.rateLimitPerSecond ?? 8;
  const burst = opts.burst ?? perSec;
  const url = new URL(opts.path, opts.host);
  for (const [k, v] of Object.entries(opts.query ?? {})) {
    if (v !== undefined && v !== null && v !== "") url.searchParams.set(k, String(v));
  }
  const retries = opts.retries ?? 3;
  const bybit = (opts.exchange ?? inferExchange(url.hostname)) === "BYBIT";
  const group = opts.limitGroup ?? (bybit ? "BYBIT" : url.host);
  let lastErr: unknown;
  for (let attempt = 0; attempt <= retries; attempt++) {
    await recalled();
    await takeToken(opts.host, burst, perSec);
    await respectLimit(group);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), opts.timeoutMs ?? 20_000);
    counters.requests++;
    try {
      const res = await fetch(url.toString(), {
        signal: controller.signal,
        headers: { accept: "application/json", "user-agent": "crypto-signal-platform/1.0" },
        cache: "no-store",
      });
      const text = await res.text();
      const limit = limitOf(group);
      const used = Number(res.headers.get("x-mbx-used-weight-1m") ?? NaN);
      if (Number.isFinite(used)) Object.assign(limit, { used, usedAt: Math.floor(Date.now() / 60_000) });
      if (!res.ok) {
        const pause = pauseFor(res.status, res.headers.get("retry-after"), text, limit.hits);
        if (pause !== null) {
          // Requests that were already on their way get the same answer; it counts once.
          if (limit.pausedUntil <= Date.now()) limit.hits++;
          limit.pausedUntil = Math.max(limit.pausedUntil, Date.now() + pause);
          limit.status = res.status;
          counters.rateLimited++;
          if (pause > WAIT_OUT_MS) keepPauses();
          throw new RateLimitedError(group, limit.pausedUntil, limit.status);
        }
        const err = new Error(
          `HTTP ${res.status} from ${url.host}${url.pathname}: ${text.slice(0, 180)}`,
        ) as Error & { status: number };
        err.status = res.status;
        // Retry only 5xx / network errors here. 451 and 403 are NOT retried
        // inside fetchJson: the caller (fapiFetch) rotates to another host for
        // those, and burning rate-limit tokens on the same blocked host would
        // otherwise triple the request count on a full 450-task scan.
        if (res.status >= 500) {
          lastErr = err;
          await sleep(300 * (attempt + 1));
          continue;
        }
        throw err;
      }
      if (!text.trim().startsWith("{") && !text.trim().startsWith("[")) {
        throw new Error(`Non-JSON response from ${url.host}${url.pathname}: ${text.slice(0, 120)}`);
      }
      const data = JSON.parse(text) as T & { retCode?: number };
      if (bybit && data?.retCode === 10006) {
        const reset = Number(res.headers.get("x-bapi-limit-reset-timestamp"));
        const now = Date.now();
        if (limit.pausedUntil <= now) limit.hits++;
        const fallback = pauseFor(429, null, "", limit.hits, now) ?? WAIT_OUT_MS;
        limit.pausedUntil = Math.max(limit.pausedUntil, now + fallback, Math.min(now + MAX_PAUSE_MS, reset + 1000) || 0);
        limit.status = 429;
        counters.rateLimited++;
        if (limit.pausedUntil - now > WAIT_OUT_MS) keepPauses();
        throw new RateLimitedError(group, limit.pausedUntil);
      }
      if (limit.pausedUntil <= Date.now()) limit.hits = 0;
      return data;
    } catch (err) {
      lastErr = err;
      counters.requestFailures++;
      if (err instanceof RateLimitedError) {
        // The next round waits the pause out.
        if (err.retryAt - Date.now() > WAIT_OUT_MS || attempt === retries) throw err;
        continue;
      }
      const e = err as { status?: number; name?: string };
      const transient = e.status === undefined || e.status >= 500;
      if (!transient || attempt === retries) throw err;
      await sleep(400 * (attempt + 1));
    } finally {
      clearTimeout(timer);
    }
  }
  throw lastErr ?? new Error("fetchJson failed");
}

/** Bounded-concurrency map. */
export async function pooledMap<T, R>(
  items: T[],
  concurrency: number,
  fn: (item: T, index: number) => Promise<R>,
): Promise<{ results: R[]; errors: Array<{ item: T; error: unknown }> }> {
  const results = new Array<R>(items.length);
  const errors: Array<{ item: T; error: unknown }> = [];
  let cursor = 0;
  const workers = Array.from({ length: Math.max(1, Math.min(concurrency, items.length)) }, async () => {
    for (;;) {
      const i = cursor++;
      if (i >= items.length) return;
      try {
        results[i] = await fn(items[i], i);
      } catch (error) {
        errors.push({ item: items[i], error });
      }
    }
  });
  await Promise.all(workers);
  return { results, errors };
}

/**
 * V3.1 P0-B: public entry point. When a governed transport hook is configured
 * (V3_GOVERNOR_ENABLED=1 or setGovernedHook), requests carrying a venue and
 * endpoint are routed through RequestGovernor with one retry owner. Legacy
 * callers/tests without the hook keep the original direct path.
 */
function inferExchange(host: string): string | undefined {
  const h = host.toLowerCase();
  if (h.includes("binance")) return "BINANCE";
  if (h.includes("bybit")) return "BYBIT";
  if (h.includes("okx")) return "OKX";
  if (h.includes("bitget")) return "BITGET";
  if (h.includes("gate")) return "GATE";
  if (h.includes("pionex")) return "PIONEX";
  return undefined;
}

function inferEndpoint(path: string): string {
  const clean = path.split("?")[0].replace(/\/$/, "");
  return clean.split("/").pop() || clean;
}

export async function fetchJson<T>(
  opts: FetchOptions & { exchange?: string; endpoint?: string; weight?: number },
): Promise<T> {
  const hook = (globalThis as typeof globalThis & { __v3FetchHook?: () => GovernedHook | null }).__v3FetchHook?.();
  if (hook) {
    const exchange = opts.exchange ?? inferExchange(opts.host);
    if (exchange) {
      // Single retry owner: strip legacy nested retries when governance is active.
      return hook<T>({
        ...opts, retries: 0,
        exchange: exchange as GovernedFetchOptions["exchange"],
        endpoint: opts.endpoint ?? inferEndpoint(opts.path),
        weight: opts.weight ?? 1,
      });
    }
  }
  return fetchJsonDirect<T>(opts);
}

export type GovernedFetchOptions = FetchOptions & { exchange: string; endpoint: string; weight?: number };
export type GovernedHook = <T>(o: GovernedFetchOptions) => Promise<T>;
