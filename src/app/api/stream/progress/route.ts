import { ensureScheduler, scheduleInfo } from "@/lib/engine/scheduler";
import { scanProgress } from "@/lib/engine/v3scanner";
import { eventStream, sharedFeed } from "@/lib/stream/feed";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export const maxDuration = 300;

/** The scan as scan_jobs and scan_tasks record it. Nothing here counts by itself, so equal readings mean nothing happened. */
async function read() {
  const [progress, schedule] = await Promise.all([scanProgress(), scheduleInfo()]);
  return {
    jobId: progress?.jobId ?? null,
    status: progress?.status ?? "IDLE",
    totalTasks: progress?.totalTasks ?? 0,
    completedTasks: progress?.completedTasks ?? 0,
    failedTasks: progress?.failedTasks ?? 0,
    completedAt: progress?.completedAt ?? null,
    nextScanAt: schedule.nextScanAt,
    scanning: schedule.scanning,
    errorMessage: progress?.errorMessage ?? null,
  };
}

/** Real scan progress as server-sent events. The scheduler follows open signals by itself, whether or not a page is open. */
export async function GET(req: Request) {
  ensureScheduler();
  const listen = sharedFeed("progress", 3000, read);
  return eventStream(req.signal, (send) => listen((text) => send(text, "progress")));
}

export async function HEAD() {
  ensureScheduler();
  const progress = await scanProgress();
  return new Response(null, { status: 200, headers: { "x-scan-job-id": String(progress?.jobId ?? 0), "x-scan-status": progress?.status ?? "IDLE" } });
}
