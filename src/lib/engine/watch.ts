/** Notices when scans stop, and sends the daily copy of the records. Runs once a minute. */
import { desc, eq, inArray } from "drizzle-orm";
import { db } from "@/db";
import { appSettings, scanJobs } from "@/db/schema";
import { getSettings } from "@/lib/settings";
import { createAlert, sendTelegramFile, telegramConfigured } from "./alerts";
import { exportBackup } from "./backup";

export function isStale(lastOkMs: number | null, now: number, minutes: number): boolean {
  return minutes > 0 && lastOkMs !== null && now - lastOkMs > minutes * 60_000;
}

/** When a scan last finished with results, whichever process ran it. */
export async function lastGoodScan(): Promise<number | null> {
  const [row] = await db
    .select({ at: scanJobs.completedAt })
    .from(scanJobs)
    .where(inArray(scanJobs.status, ["COMPLETED", "PARTIAL_FAILURE"]))
    .orderBy(desc(scanJobs.id))
    .limit(1);
  return row?.at ? row.at.getTime() : null;
}

const span = (ms: number) => (ms < 7_200_000 ? `${Math.round(ms / 60_000)} minutes` : `${Math.round(ms / 3_600_000)} hours`);

type Watch = { startedAt: number; checkedAt: number; previousOk: number | null; warned: boolean };
const globalForWatch = globalThis as typeof globalThis & { __scanWatch?: Watch };

/**
 * Warns once when scans stop while the app runs, and once when they return. The server sleeps
 * when nobody has the page open, so time before this process started is never a fault.
 */
export async function watchScans(now = Date.now()): Promise<void> {
  const w = (globalForWatch.__scanWatch ??= { startedAt: now, checkedAt: 0, previousOk: null, warned: false });
  if (now - w.checkedAt < 60_000) return;
  w.checkedAt = now;
  const { alerts } = await getSettings();
  const ok = await lastGoodScan();
  if (alerts.enabled && ok !== null) {
    if (w.previousOk !== null && ok !== w.previousOk && isStale(Math.max(w.previousOk, w.startedAt), ok, alerts.staleScanMinutes)) {
      await createAlert({ type: "SCAN_RESUMED", severity: "info", title: "Scanning is back", message: `There were no scans for ${span(ok - Math.max(w.previousOk, w.startedAt))}. Setups from that time were not recorded.` });
      w.warned = false;
    } else if (!w.warned && isStale(Math.max(ok, w.startedAt), now, alerts.staleScanMinutes)) {
      await createAlert({ type: "SCAN_STALLED", severity: "critical", title: "Scanning has stopped", message: `The last finished scan was ${span(now - ok)} ago. "No signals" may only mean that nothing is being checked. Look at the server's log or restart it.` });
      w.warned = true;
    }
  }
  if (ok !== null) w.previousOk = ok;
  if (alerts.dailyBackup) await sendDailyBackup(now);
}

const BACKUP_KEY = "last_backup";

async function sendDailyBackup(now: number): Promise<void> {
  if (!telegramConfigured()) return;
  const [row] = await db.select().from(appSettings).where(eq(appSettings.key, BACKUP_KEY)).limit(1);
  if (now - (Number((row?.value as { at?: number } | undefined)?.at) || 0) < 86_400_000) return;
  const backup = await exportBackup();
  if (!backup.signals.length) return;
  const day = new Date(now).toISOString().slice(0, 10);
  const sent = await sendTelegramFile(`confluence-backup-${day}.json`, JSON.stringify(backup), `Daily backup: ${backup.signals.length} signals. Restore it on the Settings page.`);
  // A failed send is tried again in an hour, not every minute.
  const value = { at: sent.ok ? now : now - 82_800_000, ok: sent.ok };
  await db.insert(appSettings).values({ key: BACKUP_KEY, value }).onConflictDoUpdate({ target: appSettings.key, set: { value, updatedAt: new Date() } });
}
