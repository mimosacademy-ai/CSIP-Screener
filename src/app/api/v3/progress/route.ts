import { NextResponse } from "next/server";
import { scanProgress, processingSymbols, monitorEntryValidity } from "@/lib/engine/v3scanner";
import { scheduleInfo, ensureScheduler } from "@/lib/engine/scheduler";
import { getSettings } from "@/lib/settings";
import { activePresetConfig } from "@/lib/engine/presets";

export const dynamic = "force-dynamic";

/** Live scan monitor payload — counters come from scan_jobs/scan_tasks, never simulated. */
export async function GET(req: Request) {
  ensureScheduler();
  const url = new URL(req.url);
  const [progress, processing, schedule, settings, preset] = await Promise.all([
    scanProgress(),
    processingSymbols(),
    scheduleInfo(),
    getSettings(),
    activePresetConfig(),
  ]);

  // Optionally drive the price-based validity monitor on this request so the
  // entry statuses stay current even between scans.
  let validity = null;
  if (url.searchParams.get("monitor") === "1") {
    try {
      validity = await monitorEntryValidity(settings, preset);
    } catch (err) {
      validity = { error: (err as Error).message };
    }
  }

  const totalTasks = progress?.totalTasks ?? settings.universeSize * preset.signalTimeframes.length;
  return NextResponse.json({
    available: Boolean(progress),
    progress,
    processing,
    schedule,
    preset: { id: preset.id, name: preset.name, version: preset.version, signalTimeframes: preset.signalTimeframes, entryToleranceAtr: preset.entryToleranceAtr, expiryCandles: preset.expiryCandles, minRating: preset.minRating },
    totals: {
      totalPairs: progress?.totalPairs ?? settings.universeSize,
      totalTasks,
      completedTasks: progress?.completedTasks ?? 0,
      successfulTasks: progress?.successfulTasks ?? 0,
      failedTasks: progress?.failedTasks ?? 0,
      pendingTasks: progress?.pendingTasks ?? totalTasks,
      processingTasks: progress?.processingTasks ?? 0,
      progressPct: progress?.progressPct ?? 0,
    },
    validity,
    formula: "Task Progress = Completed Tasks / Total Scheduled Tasks × 100 (completed = successfully processed + terminally failed)",
    note: progress ? undefined : "No full scan has completed yet. Run SCAN NOW to start one.",
  });
}
