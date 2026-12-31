/**
 * Scanner efficiency primitives and reproducible benchmark (V3 P0 §5.1).
 *
 * Bounded concurrency, in-flight request deduplication, time-bounded and
 * memory-bounded caches with explicit invalidation, and feature reuse. No
 * unbounded parallelism and no unbounded caches.
 */
import { pooledMap } from "@/lib/providers/http";

export type CacheOptions = {
  ttlMs: number;
  maxEntries: number;
  now?: () => number;
};

/** LRU + TTL cache with explicit invalidation. */
export class BoundedCache<K, V> {
  private readonly map = new Map<K, { value: V; expiresAt: number }>();
  private readonly ttlMs: number;
  private readonly maxEntries: number;
  private readonly clock: () => number;
  hits = 0;
  misses = 0;
  evictions = 0;

  constructor(opts: CacheOptions) {
    this.ttlMs = opts.ttlMs;
    this.maxEntries = Math.max(1, opts.maxEntries);
    this.clock = opts.now ?? Date.now;
  }

  get(key: K): V | undefined {
    const entry = this.map.get(key);
    if (!entry) { this.misses++; return undefined; }
    if (entry.expiresAt <= this.clock()) {
      this.map.delete(key);
      this.misses++;
      return undefined;
    }
    // Refresh LRU position.
    this.map.delete(key);
    this.map.set(key, entry);
    this.hits++;
    return entry.value;
  }

  set(key: K, value: V, ttlMs = this.ttlMs): void {
    if (this.map.has(key)) this.map.delete(key);
    this.map.set(key, { value, expiresAt: this.clock() + ttlMs });
    while (this.map.size > this.maxEntries) {
      const oldest = this.map.keys().next().value;
      if (oldest === undefined) break;
      this.map.delete(oldest);
      this.evictions++;
    }
  }

  delete(key: K): boolean { return this.map.delete(key); }
  invalidatePrefix(prefix: string): number {
    let removed = 0;
    for (const key of this.map.keys()) {
      if (typeof key === "string" && key.startsWith(prefix)) { this.map.delete(key); removed++; }
    }
    return removed;
  }
  clear(): void { this.map.clear(); }
  get size(): number { return this.map.size; }
  get stats() { return { hits: this.hits, misses: this.misses, evictions: this.evictions, size: this.map.size }; }
}

/** Deduplicates concurrent in-flight async calls with the same key. */
export class RequestDeduplicator<K, V> {
  private readonly inFlight = new Map<K, Promise<V>>();
  private readonly cache: BoundedCache<K, V>;

  constructor(opts: CacheOptions) {
    this.cache = new BoundedCache<K, V>(opts);
  }

  async get(key: K, loader: () => Promise<V>, opts: { bypassCache?: boolean } = {}): Promise<{ value: V; fromCache: boolean; deduplicated: boolean }> {
    if (!opts.bypassCache) {
      const cached = this.cache.get(key);
      if (cached !== undefined) return { value: cached, fromCache: true, deduplicated: false };
    }
    const pending = this.inFlight.get(key);
    if (pending) return { value: await pending, fromCache: false, deduplicated: true };
    const promise = loader().then((value) => {
      this.cache.set(key, value);
      return value;
    }).finally(() => this.inFlight.delete(key));
    this.inFlight.set(key, promise);
    return { value: await promise, fromCache: false, deduplicated: false };
  }

  invalidate(key: K): void { this.cache.delete(key); }
  clear(): void { this.cache.clear(); }
  get stats() { return this.cache.stats; }
}

/** Bounded-concurrency scan with per-task error isolation and deterministic order. */
export async function scanPooled<T, R>(
  items: readonly T[],
  concurrency: number,
  fn: (item: T, index: number) => Promise<R>,
): Promise<{ results: Array<R | null>; errors: Array<{ index: number; message: string }>; concurrency: number }> {
  const cap = Math.max(1, Math.min(64, Math.floor(concurrency)));
  const { results, errors } = await pooledMap([...items], cap, fn);
  return {
    results,
    errors: errors.map((e) => ({ index: items.indexOf(e.item), message: (e.error as Error)?.message ?? String(e.error) })),
    concurrency: cap,
  };
}

/** Deterministic before/after benchmark for a representative scanner workload. */
export type BenchmarkResult = {
  label: string;
  tasks: number;
  concurrency: number;
  durationMs: number;
  requests: number;
  cacheHits: number;
  deduplicated: number;
  errors: number;
};

export async function benchmarkWorkload(args: {
  label: string;
  tasks: number;
  concurrency: number;
  keys: number;
  latencyMs?: number;
}): Promise<BenchmarkResult> {
  const dedup = new RequestDeduplicator<string, number>({ ttlMs: 60_000, maxEntries: Math.max(10, args.keys * 2) });
  const start = Date.now();
  let requests = 0, cacheHits = 0, deduplicated = 0;
  const keys = Array.from({ length: args.keys }, (_, i) => `pair:${i}`);
  const items = Array.from({ length: args.tasks }, (_, i) => keys[i % keys.length]);
  const outcome = await scanPooled(items, args.concurrency, async (key) => {
    const r = await dedup.get(key, async () => {
      requests++;
      if (args.latencyMs) await new Promise((resolve) => setTimeout(resolve, args.latencyMs));
      return key.length;
    });
    if (r.fromCache) cacheHits++;
    if (r.deduplicated) deduplicated++;
    return r.value;
  });
  return {
    label: args.label,
    tasks: args.tasks,
    concurrency: outcome.concurrency,
    durationMs: Date.now() - start,
    requests,
    cacheHits,
    deduplicated,
    errors: outcome.errors.length,
  };
}
