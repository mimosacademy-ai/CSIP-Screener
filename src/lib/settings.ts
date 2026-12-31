import { and, eq, sql } from "drizzle-orm";
import { db } from "@/db";
import { appSettings, tradingPresets } from "@/db/schema";
import { DEFAULT_SETTINGS, isActiveSignalTimeframe, SETTINGS_REVISION, type AppSettings } from "./config";

const SETTINGS_KEY = "platform";

/** On globalThis: a change saved through one bundle must be seen by the scanner in another. */
const g = globalThis as typeof globalThis & { __settings?: { value: AppSettings; at: number } | null; __activePreset?: unknown };
/** Every save clears what is held, so this only bounds how long a change made outside the app goes unseen. */
const TTL_MS = 60_000;

function deepMerge<T>(base: T, patch: unknown): T {
  if (patch === null || patch === undefined) return base;
  if (Array.isArray(base) || Array.isArray(patch)) return (patch as T) ?? base;
  if (typeof base !== "object" || typeof patch !== "object") return (patch as T) ?? base;
  const out: Record<string, unknown> = { ...(base as Record<string, unknown>) };
  for (const [k, v] of Object.entries(patch as Record<string, unknown>)) {
    const b = (base as Record<string, unknown>)[k];
    out[k] = b !== undefined && typeof b === "object" && b !== null ? deepMerge(b, v) : v;
  }
  return out as T;
}

/** Revision 3 follows 150 pairs. Only a coverage below that is raised; every other stored setting stays as it was. */
export function widen(old: AppSettings): AppSettings {
  const d = DEFAULT_SETTINGS;
  const universeSize = Math.max(old.universeSize, d.universeSize);
  return {
    ...old,
    universeSize,
    // Pairs that are listed but not scanned would be shown without ever being analysed.
    maxPairsPerScan: Math.max(old.maxPairsPerScan, universeSize),
    universeRefreshSeconds: Math.min(old.universeRefreshSeconds, d.universeRefreshSeconds),
  };
}

/** Revision 4 measures opportunities on one scale for all timeframes, on which the old grade limits mean something else. Limits the operator chose stay. */
export function regrade(old: AppSettings): AppSettings {
  const { A, B, C } = old.opportunities.grades;
  return A === 75 && B === 66 && C === 58 ? { ...old, opportunities: { ...old.opportunities, grades: DEFAULT_SETTINGS.opportunities.grades } } : old;
}

/** Revision 5 makes H1/H4 the production default without hiding an explicit M15 research choice. */
export function timeframePolicy(old: AppSettings): AppSettings {
  const d = DEFAULT_SETTINGS;
  const active = old.signalTimeframes.filter(isActiveSignalTimeframe);
  return {
    ...old,
    preferredTimeframe: old.preferredTimeframe === "1h" || old.preferredTimeframe === "4h" ? old.preferredTimeframe : d.preferredTimeframe,
    signalTimeframes: active.length ? active : [...d.signalTimeframes],
    backtestEntryTf: old.backtestEntryTf === "1h" || old.backtestEntryTf === "4h" ? old.backtestEntryTf : d.backtestEntryTf,
    research: { ...old.research, allowM15: old.research.allowM15 === true },
  };
}

async function upgradeStored(old: AppSettings, revision: number): Promise<AppSettings> {
  const value = timeframePolicy({ ...regrade(revision < 3 ? widen(old) : old), revision: SETTINGS_REVISION });
  await db.update(appSettings).set({ value, updatedAt: new Date() }).where(eq(appSettings.key, SETTINGS_KEY));
  return value;
}

/**
 * Moves an installation from before the agent panel to its market and mode: Binance
 * first with failover, 150 pairs, and H1/H4 production signals. Runs once; later
 * choices made on the settings page are kept. A Custom preset stays selected.
 */
async function upgrade(old: AppSettings): Promise<AppSettings> {
  const d = DEFAULT_SETTINGS;
  const value = timeframePolicy({
    ...regrade(old),
    universeSize: d.universeSize, maxPairsPerScan: d.maxPairsPerScan, minTurnover24hUsd: d.minTurnover24hUsd,
    preferredTimeframe: d.preferredTimeframe, signalTimeframes: d.signalTimeframes, minScore: d.minScore, minRiskReward: d.minRiskReward, backtestEntryTf: d.backtestEntryTf,
    revision: SETTINGS_REVISION,
  });
  await db.transaction(async (tx) => {
    await tx.update(appSettings).set({ value, updatedAt: new Date() }).where(eq(appSettings.key, SETTINGS_KEY));
    const [custom] = await tx.select({ id: tradingPresets.id }).from(tradingPresets).where(and(eq(tradingPresets.id, "custom"), eq(tradingPresets.active, true)));
    if (!custom) await tx.update(tradingPresets).set({ active: sql`${tradingPresets.id} = 'scalper'` });
  });
  g.__activePreset = null;
  return value;
}

export async function getSettings(): Promise<AppSettings> {
  if (g.__settings && Date.now() - g.__settings.at < TTL_MS) return g.__settings.value;
  const rows = await db
    .select()
    .from(appSettings)
    .where(eq(appSettings.key, SETTINGS_KEY))
    .limit(1);
  let value = DEFAULT_SETTINGS;
  if (rows.length > 0) {
    const stored = rows[0].value as Record<string, unknown>;
    value = deepMerge(DEFAULT_SETTINGS, stored);
    const revision = Number(stored.revision ?? 1);
    if (revision < 2) value = await upgrade(value);
    else if (revision < SETTINGS_REVISION) value = await upgradeStored(value, revision);
  }
  g.__settings = { value, at: Date.now() };
  return value;
}

export async function saveSettings(patch: unknown): Promise<AppSettings> {
  const current = await getSettings();
  const next = timeframePolicy({ ...deepMerge(current, patch), revision: SETTINGS_REVISION });
  await db
    .insert(appSettings)
    .values({ key: SETTINGS_KEY, value: next as unknown as Record<string, unknown> })
    .onConflictDoUpdate({
      target: appSettings.key,
      set: { value: next as unknown as Record<string, unknown>, updatedAt: new Date() },
    });
  g.__settings = { value: next, at: Date.now() };
  return next;
}

export function invalidateSettingsCache() {
  g.__settings = null;
}

export function validateWeights(weights: AppSettings["scoreWeights"]): string[] {
  const total = Object.values(weights).reduce((a, b) => a + b, 0);
  return total === 100 ? [] : [`Scoring weights must sum to 100 (currently ${total}).`];
}
