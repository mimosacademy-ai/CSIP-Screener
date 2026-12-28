import { eq } from "drizzle-orm";
import { db } from "@/db";
import { appSettings } from "@/db/schema";
import { DEFAULT_SETTINGS, type AppSettings } from "./config";

const SETTINGS_KEY = "platform";

let cache: { value: AppSettings; at: number } | null = null;
const TTL_MS = 5_000;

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

export async function getSettings(): Promise<AppSettings> {
  if (cache && Date.now() - cache.at < TTL_MS) return cache.value;
  const rows = await db
    .select()
    .from(appSettings)
    .where(eq(appSettings.key, SETTINGS_KEY))
    .limit(1);
  let value = DEFAULT_SETTINGS;
  if (rows.length > 0) value = deepMerge(DEFAULT_SETTINGS, rows[0].value);
  cache = { value, at: Date.now() };
  return value;
}

export async function saveSettings(patch: unknown): Promise<AppSettings> {
  const current = await getSettings();
  const next = deepMerge(current, patch);
  await db
    .insert(appSettings)
    .values({ key: SETTINGS_KEY, value: next as unknown as Record<string, unknown> })
    .onConflictDoUpdate({
      target: appSettings.key,
      set: { value: next as unknown as Record<string, unknown>, updatedAt: new Date() },
    });
  cache = { value: next, at: Date.now() };
  return next;
}

export function invalidateSettingsCache() {
  cache = null;
}

export function validateWeights(weights: AppSettings["weights"]): string[] {
  const total = Object.values(weights).reduce((a, b) => a + b, 0);
  return total === 100 ? [] : [`Scoring weights must sum to 100 (currently ${total}).`];
}
