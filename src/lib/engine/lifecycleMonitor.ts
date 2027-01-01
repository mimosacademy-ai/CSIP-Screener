import { inArray } from "drizzle-orm";
import { db } from "@/db";
import { signals } from "@/db/schema";
import { OPEN_SIGNAL_STATUSES } from "@/lib/config";
import { log, recordHealth } from "@/lib/health";
import { adviseRollback } from "@/lib/intel/rollback";
import { emit, on } from "@/lib/intel/orchestrator";
import { reviewEnded } from "@/lib/learning/review";
import { getSettings } from "@/lib/settings";
import { setUrgentSymbols, startPriceHub, stopPriceHub, tickPriceHub } from "@/lib/stream/priceHub";
import { LIFECYCLE_POLL_MS, lifecycleTask } from "./lifecycleTask";
import { monitorEntryValidity } from "./v3scanner";

const REVIEW_EVERY_MS = 5 * 60_000;

export async function openSignalSymbols(): Promise<string[]> {
  const rows = await db.selectDistinct({ symbol: signals.symbol }).from(signals).where(inArray(signals.status, OPEN_SIGNAL_STATUSES));
  return rows.map((r) => r.symbol);
}

/** In the dedicated worker this owns its own open-signal feed, not the scanner's universe streams. */
export function startLifecycleMonitor(worker?: { verifyLease(): Promise<boolean> }) {
  let stopping = false;
  let lastReviewMs = 0;
  on("SIGNAL_ENDED", reviewEnded);
  on("SIGNAL_REVIEWED", adviseRollback);
  const task = lifecycleTask({
    intervalSeconds: async () => (await getSettings()).tickIntervalSeconds,
    monitor: async () => {
      if (worker) {
        if (!await worker.verifyLease() || stopping) return;
        const open = await openSignalSymbols();
        if (stopping) return;
        setUrgentSymbols(open);
        startPriceHub([...new Set([...open, "BTCUSDT", "ETHUSDT"])]);
      }
      const counts = await monitorEntryValidity();
      const degraded = counts.errors || counts.noPrice;
      void recordHealth("monitor", degraded ? "DEGRADED" : "OK", degraded
        ? `${counts.errors} signals could not be updated; ${counts.noPrice} missing price data` : "Open signals are followed");
      // Review is not protective work; never wait for it inside the pass.
      const now = Date.now();
      if (!stopping && (counts.changed || now - lastReviewMs >= REVIEW_EVERY_MS)) {
        lastReviewMs = now;
        emit("SIGNAL_ENDED", String(now));
      }
      return counts;
    },
  });
  const tick = () => {
    // Keepalive for the dedicated price stream; embedded mode is driven by the scheduler's feed loop.
    if (worker) {
      try { tickPriceHub(); } catch { log("warn", "monitor-price-keepalive-failed"); }
    }
    void task.tick().catch(() => { void recordHealth("monitor", "DOWN", "Lifecycle pass failed"); });
  };
  const timer = setInterval(tick, LIFECYCLE_POLL_MS);
  if (worker) tick();
  return {
    snapshot: task.snapshot,
    async stop() {
      stopping = true;
      clearInterval(timer);
      // The in-flight pass can use cached prices until it settles.
      try { await task.stop(); } finally { if (worker) stopPriceHub(); }
    },
  };
}
