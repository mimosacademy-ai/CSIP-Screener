/** Copies of the signal records: a JSON file that can be restored, and a CSV to read. */
import { asc, desc, eq, getTableColumns, getTableName, ne, sql } from "drizzle-orm";
import type { PgTable } from "drizzle-orm/pg-core";
import { db } from "@/db";
import {
  agentAssessments, agentDebates, improvementProposals, lifecycleEvents, marketSnapshots, modelInvocations, paperTrades, riskDecisions, signalCandidates, signalIndicatorSnapshots, signalLedger, signals, strategyEvents, strategyVersions, tradeReviews, tradingPresets,
  researchExperiments, signalConfigEvents, signalConfigs, traderTrades, validationRuns,
} from "@/db/schema";
import { forgetConfigs } from "@/lib/lab/registry";
import { resetVersionCache } from "@/lib/learning/versions";
import { getSettings, saveSettings } from "@/lib/settings";
import { sanitizeSettingsPatch } from "@/lib/settings-validator";

type SignalRecord = typeof signals.$inferSelect;
export type Backup = { app: "confluence"; format: 1; createdAt: string; settings: unknown; customPreset: unknown; signals: Array<Record<string, unknown>>; records?: Record<string, Array<Record<string, unknown>>> };

/** The panel's records, parents before children. */
const RECORDS = {
  signalIndicatorSnapshots, strategyVersions, strategyEvents, signalCandidates, marketSnapshots, agentAssessments, agentDebates, riskDecisions, lifecycleEvents, paperTrades, tradeReviews, improvementProposals, validationRuns, modelInvocations, researchExperiments, signalLedger, signalConfigs, signalConfigEvents, traderTrades,
} satisfies Record<string, PgTable>;

/** About a month. The whole file is built in memory, and a free server has little of it. */
const LEDGER_ROWS = 20_000;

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
    records: Object.fromEntries(await Promise.all(Object.entries(RECORDS).map(async ([name, table]) => [name, await (table === signalLedger ? db.select().from(signalLedger).orderBy(desc(signalLedger.confirmedAt)).limit(LEDGER_ROWS)
      // The signals it left are only told apart by their reason, and there are hundreds a day.
      : table === traderTrades ? db.select().from(traderTrades).where(ne(traderTrades.status, "SKIPPED")) : db.select().from(table as PgTable))] as const))),
  };
}

/** Known columns only, with dates turned back into dates. Null when the row is not a signal. */
export const readSignal = (raw: unknown) => readRow(signals, raw, true) as typeof signals.$inferInsert | null;

function readRow(table: PgTable, raw: unknown, dropId = false): Record<string, unknown> | null {
  if (typeof raw !== "object" || raw === null) return null;
  const out: Record<string, unknown> = {};
  for (const [name, column] of Object.entries(getTableColumns(table))) {
    const value = (raw as Record<string, unknown>)[name];
    if ((dropId && name === "id") || value === undefined) continue;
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
  const missing = Object.entries(getTableColumns(table)).some(([name, c]) => c.notNull && !c.hasDefault && !(name in out));
  return missing ? null : out;
}

/** Adds the signals that are not here yet. Nothing already recorded is changed. */
export async function restoreBackup(raw: unknown): Promise<{ added: number; known: number; invalid: number; settings: boolean; records: boolean }> {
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
  const records = await restoreRecords(file.records);
  if (records) { resetVersionCache(); forgetConfigs(); }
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
  return { added, known: valid.length - added, invalid: rows.length - valid.length, settings, records };
}

/**
 * The panel's records refer to each other by number, so they are only restored where there
 * are none yet, all together or not at all.
 */
async function restoreRecords(file: Backup["records"]): Promise<boolean> {
  if (typeof file !== "object" || file === null) return false;
  const [used] = await db.select({ id: signalCandidates.signalId }).from(signalCandidates).limit(1);
  if (used) return false;
  return db.transaction(async (tx) => {
    let any = false;
    // A new app writes its own first version as soon as a page is opened. Left in place it would
    // win over the one in the file, and the rules approved there would not be the active ones.
    if (Array.isArray(file.strategyVersions) && file.strategyVersions.length && (await tx.$count(strategyVersions)) <= 1) {
      await tx.delete(strategyEvents);
      await tx.delete(strategyVersions);
    }
    // The same for the first configuration of each timeframe.
    if (Array.isArray(file.signalConfigs) && file.signalConfigs.length && !(await tx.$count(signalConfigEvents, eq(signalConfigEvents.actor, "USER")))) {
      await tx.delete(signalConfigEvents);
      await tx.delete(signalConfigs);
    }
    for (const [name, table] of Object.entries(RECORDS) as Array<[string, PgTable]>) {
      const raw = Array.isArray(file[name]) ? file[name] : [];
      const rows = raw.map((r) => readRow(table, r));
      if (rows.some((r) => r === null)) throw new Error(`The ${name} records in this file are damaged. Nothing of the panel was restored.`);
      for (let i = 0; i < rows.length; i += 200) await tx.insert(table).values(rows.slice(i, i + 200) as never).onConflictDoNothing();
      any ||= rows.length > 0;
      const id = getTableColumns(table).id;
      if (id?.dataType === "number") await tx.execute(sql`select setval(pg_get_serial_sequence(${getTableName(table)}, 'id'), greatest((select coalesce(max(id), 0) from ${table}), 1))`);
    }
    return any;
  });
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
