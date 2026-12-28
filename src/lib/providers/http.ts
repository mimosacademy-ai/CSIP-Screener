/** Minimal JSON HTTP client with token-bucket rate limiting, retries and timeouts. */

type Bucket = { tokens: number; last: number; max: number; refilPerSec: number };
const buckets = new Map<string, Bucket>();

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

export function sleep(ms: number) {
  return new Promise<void>((r) => setTimeout(r, ms));
}

export type FetchOptions = {
  host: string;
  path: string;
  query?: Record<string, string | number | undefined>;
  rateLimitPerSecond?: number;
  burst?: number;
  timeoutMs?: number;
  retries?: number;
};

export async function fetchJson<T>(opts: FetchOptions): Promise<T> {
  const perSec = opts.rateLimitPerSecond ?? 8;
  const burst = opts.burst ?? perSec;
  const url = new URL(opts.path, opts.host);
  for (const [k, v] of Object.entries(opts.query ?? {})) {
    if (v !== undefined && v !== null && v !== "") url.searchParams.set(k, String(v));
  }
  const retries = opts.retries ?? 3;
  let lastErr: unknown;
  for (let attempt = 0; attempt <= retries; attempt++) {
    await takeToken(opts.host, burst, perSec);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), opts.timeoutMs ?? 20_000);
    try {
      const res = await fetch(url.toString(), {
        signal: controller.signal,
        headers: { accept: "application/json", "user-agent": "crypto-signal-platform/1.0" },
        cache: "no-store",
      });
      const text = await res.text();
      if (!res.ok) {
        const err = new Error(
          `HTTP ${res.status} from ${url.host}${url.pathname}: ${text.slice(0, 180)}`,
        ) as Error & { status: number };
        err.status = res.status;
        // Retry only 5xx / 429 / network errors here. 451 and 403 are NOT retried
        // inside fetchJson: the caller (fapiFetch) rotates to another host for
        // those, and burning rate-limit tokens on the same blocked host would
        // otherwise triple the request count on a full 450-task scan.
        if (res.status >= 500 || res.status === 429) {
          lastErr = err;
          await sleep(300 * (attempt + 1));
          continue;
        }
        throw err;
      }
      if (!text.trim().startsWith("{") && !text.trim().startsWith("[")) {
        throw new Error(`Non-JSON response from ${url.host}${url.pathname}: ${text.slice(0, 120)}`);
      }
      return JSON.parse(text) as T;
    } catch (err) {
      lastErr = err;
      const e = err as { status?: number; name?: string };
      const transient = e.status === undefined || e.status >= 500 || e.status === 429;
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
