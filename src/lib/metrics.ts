/** Counters of this process, for the system page and the health check. They live on globalThis because Next.js loads modules once per bundle. */
export type Counters = {
  startedAt: number;
  /** Timeframe readings computed, and the ones reused because no candle had changed. */
  analysesComputed: number;
  analysesReused: number;
  /** Time spent computing readings. */
  analysisMs: number;
  /** Queries sent to the database, and the time they took to answer. */
  dbQueries: number;
  dbMs: number;
  requests: number;
  requestFailures: number;
  rateLimited: number;
  /** From the close of the signal's candle to its publication, newest last. */
  signalLatencyMs: number[];
};
const g = globalThis as typeof globalThis & { __counters?: Counters };
export const counters = (g.__counters ??= { startedAt: Date.now(), analysesComputed: 0, analysesReused: 0, analysisMs: 0, dbQueries: 0, dbMs: 0, requests: 0, requestFailures: 0, rateLimited: 0, signalLatencyMs: [] });

export function recordSignalLatency(ms: number) {
  counters.signalLatencyMs.push(ms);
  if (counters.signalLatencyMs.length > 50) counters.signalLatencyMs.shift();
}

/** Scans finished in a window against the ones the schedule asked for. A server that slept shows up here and nowhere else. */
export function coverage(finished: number, windowMs: number, intervalSeconds: number): { finished: number; expected: number; pct: number } {
  const expected = Math.max(1, Math.floor(windowMs / (intervalSeconds * 1000)));
  return { finished, expected, pct: Math.min(100, Math.round((finished / expected) * 100)) };
}
