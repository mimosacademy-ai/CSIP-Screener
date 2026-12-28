import { ensureScheduler, scheduleInfo } from "@/lib/engine/scheduler";
import { scanProgress, processingSymbols } from "@/lib/engine/v3scanner";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export const maxDuration = 300;

/**
 * Server-Sent Events stream of REAL scan progress.
 *
 * Counters are read from scan_jobs / scan_tasks (actual backend work), never
 * simulated with a frontend timer. The event loop also drives the price-based
 * entry-validity monitor so signal statuses stay current.
 */
export async function GET(req: Request) {
  ensureScheduler();
  const encoder = new TextEncoder();

  const stream = new ReadableStream({
    async start(controller) {
      let closed = false;
      const send = (obj: unknown, event = "progress") => {
        if (closed) return;
        try {
          controller.enqueue(encoder.encode(`event: ${event}\ndata: ${JSON.stringify(obj)}\n\n`));
        } catch {
          closed = true;
        }
      };

      let lastJobId: number | null = null;
      let counter = 0;
      const timer = setInterval(async () => {
        try {
          const [progress, schedule, processing] = await Promise.all([scanProgress(), scheduleInfo(), processingSymbols()]);
          if (progress) lastJobId = progress.jobId;
          send({
            jobId: progress?.jobId ?? null,
            status: progress?.status ?? "IDLE",
            presetId: progress?.presetId ?? null,
            totalPairs: progress?.totalPairs ?? 0,
            totalTasks: progress?.totalTasks ?? 0,
            completedTasks: progress?.completedTasks ?? 0,
            successfulTasks: progress?.successfulTasks ?? 0,
            failedTasks: progress?.failedTasks ?? 0,
            pendingTasks: progress?.pendingTasks ?? 0,
            processingTasks: progress?.processingTasks ?? 0,
            completedPairs: progress?.completedPairs ?? 0,
            signalsDetected: progress?.signalsDetected ?? 0,
            progressPct: progress ? Number(progress.progressPct.toFixed(1)) : 0,
            durationMs: progress?.durationMs ?? null,
            startedAt: progress?.startedAt ?? null,
            completedAt: progress?.completedAt ?? null,
            currentlyProcessing: processing,
            nextScanAt: schedule.nextScanAt,
            secondsUntilNextScan: schedule.secondsUntilNextScan,
            scanning: schedule.scanning,
            lastScanStatus: schedule.lastScanStatus,
            errorMessage: progress?.errorMessage ?? null,
            ts: Date.now(),
          });
          counter++;
          // refresh entry validity every 5th tick (~15s) without recomputing indicators
          if (counter % 5 === 0) {
            const { monitorEntryValidity } = await import("@/lib/engine/v3scanner");
            const { getSettings } = await import("@/lib/settings");
            const { activePresetConfig } = await import("@/lib/engine/presets");
            const counts = await monitorEntryValidity(await getSettings(), await activePresetConfig());
            send(counts, "validity");
          }
        } catch (err) {
          send({ error: (err as Error).message, ts: Date.now() }, "error");
        }
      }, 3000);

      req.signal.addEventListener("abort", () => {
        closed = true;
        clearInterval(timer);
        try {
          controller.close();
        } catch {
          /* already closed */
        }
      });
    },
  });

  return new Response(stream, {
    headers: {
      "content-type": "text/event-stream",
      "cache-control": "no-cache, no-transform",
      connection: "keep-alive",
      "x-accel-buffering": "no",
    },
  });
}

export async function HEAD() {
  ensureScheduler();
  const progress = await scanProgress();
  return new Response(null, { status: 200, headers: { "x-scan-job-id": String(progress?.jobId ?? 0), "x-scan-status": progress?.status ?? "IDLE" } });
}
