/** Copies of the signal records: a JSON file that can be restored, and a CSV to read. */
import { asc, eq, getTableColumns } from "drizzle-orm";
import { db } from "@/db";
import { signals, tradingPresets } from "@/db/schema";
import { getSettings, saveSettings } from "@/lib/settings";
import { sanitizeSettingsPatch } from "@/lib/settings-validator";

type SignalRecord = typeof signals.$inferSelect;
export type Backup = { app: "confluence"; format: 1; createdAt: string; settings: unknown; customPreset: unknown; signals: Array<Record<string, unknown>> };

export async function exportBackup(): Promise<Backup> {
  const rows = await db.select().from(signals).orderBy(asc(signals.detectedAt));
  const [custom] = await db.select().from(tradingPresets).where(eq(tradingPresets.id, "custom")).limit(1);
  return {
    app: "confluence",
    format: 1,
    createdAt: new Date().toISOString(),
    settings: await getSettings(),
    customPreset: custom?.configuration ?? null,
    signals: rows.map(({ id: _id, ...r }) => r),
  };
}

/** Known columns only, with dates turned back into dates. Null when the row is not a signal. */
export function readSignal(raw: unknown): typeof signals.$inferInsert | null {
  if (typeof raw !== "object" || raw === null) return null;
  const out: Record<string, unknown> = {};
  for (const [name, column] of Object.entries(getTableColumns(signals))) {
    const value = (raw as Record<string, unknown>)[name];
    if (name === "id" || value === undefined) continue;
    if (value === null) {
      if (column.notNull) return null;
      out[name] = null;
    } else if (column.dataType === "date") {
      const date = new Date(value as string);
      if (Number.isNaN(date.getTime())) return null;
      out[name] = date;
    } else if (column.dataType === "number" && typeof value !== "number") return null;
    else if (column.dataType === "string" && typeof value !== "string") return null;
    else out[name] = value;
  }
  const missing = Object.entries(getTableColumns(signals)).some(([name, c]) => c.notNull && !c.hasDefault && !(name in out));
  return missing ? null : (out as typeof signals.$inferInsert);
}

/** Adds the signals that are not here yet. Nothing already recorded is changed. */
export async function restoreBackup(raw: unknown): Promise<{ added: number; known: number; invalid: number; settings: boolean }> {
  const file = raw as Partial<Backup> | null;
  if (file?.app !== "confluence" || file.format !== 1 || !Array.isArray(file.signals)) throw new Error("This is not a Confluence backup file.");
  const rows = file.signals.map(readSignal);
  const valid = rows.filter((r) => r !== null);
  // An empty app takes the settings too; one in use keeps its own.
  const [existing] = await db.select({ id: signals.id }).from(signals).limit(1);
  let added = 0;
  for (let i = 0; i < valid.length; i += 200) {
    added += (await db.insert(signals).values(valid.slice(i, i + 200)).onConflictDoNothing({ target: signals.signalId }).returning({ id: signals.id })).length;
  }
  let settings = false;
  if (!existing && typeof file.customPreset === "object" && file.customPreset !== null) {
    await db
      .insert(tradingPresets)
      .values({ id: "custom", name: "Custom", builtIn: false, active: false, configuration: file.customPreset as Record<string, unknown> })
      .onConflictDoNothing({ target: tradingPresets.id });
  }
  if (!existing && typeof file.settings === "object" && file.settings !== null) {
    const { patch } = sanitizeSettingsPatch(file.settings);
    if (Object.keys(patch).length) {
      await saveSettings(patch);
      settings = true;
    }
  }
  return { added, known: valid.length - added, invalid: rows.length - valid.length, settings };
}

const CSV: Array<[string, (r: SignalRecord) => unknown]> = [
  ["published_utc", (r) => r.detectedAt.toISOString()],
  ["pair", (r) => r.symbol],
  ["timeframe", (r) => r.entryTf],
  ["side", (r) => r.direction],
  ["score", (r) => r.score],
  ["preset", (r) => r.presetId],
  ["strategy", (r) => r.strategyVersion],
  ["bitcoin", (r) => r.btcAlignment],
  ["funding_rate", (r) => r.fundingRate],
  ["planned_entry", (r) => r.triggerPrice],
  ["filled_at_price", (r) => (r.triggeredAt ? r.entryPrice : null)],
  ["stop", (r) => r.stopLoss],
  ["tp1", (r) => r.tp1],
  ["tp2", (r) => (r.trailDistance ? null : r.tp2)],
  ["tp3", (r) => (r.trailDistance ? null : r.tp3)],
  ["trail_distance", (r) => r.trailDistance],
  ["outcome", (r) => r.entryStatus],
  ["reached_tp1", (r) => (r.tp1HitAt ? "yes" : "no")],
  ["closed_utc", (r) => r.exitAt?.toISOString()],
  ["exit_price", (r) => r.exitPrice],
  ["result_r", (r) => r.realizedR],
];

export function signalsCsv(rows: SignalRecord[]): string {
  const cell = (v: unknown) => {
    const s = String(v ?? "");
    return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  return [CSV.map(([h]) => h), ...rows.map((r) => CSV.map(([, get]) => get(r)))].map((l) => l.map(cell).join(",")).join("\n") + "\n";
}

export async function exportCsv(): Promise<string> {
  return signalsCsv(await db.select().from(signals).orderBy(asc(signals.detectedAt)));
}
