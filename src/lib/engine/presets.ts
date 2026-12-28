/**
 * Trading preset service (Scalper / Intraday / Swing / custom).
 * Presets are persisted and versioned so historical results stay reproducible.
 */
import { eq, sql } from "drizzle-orm";
import { db } from "@/db";
import { tradingPresets } from "@/db/schema";
import { DEFAULT_SETTINGS, PRESETS, type PresetConfig, type PresetId, isPresetId } from "@/lib/config";

const BUILTIN_IDS: PresetId[] = ["scalper", "intraday", "swing"];

let activePreset: PresetId | "custom" = "intraday";
let activeConfig: PresetConfig = PRESETS.intraday;

export function presetDefinitions(): PresetConfig[] {
  return Object.values(PRESETS);
}

export function builtinIds(): PresetId[] {
  return BUILTIN_IDS;
}

export function activePresetId(): PresetId | "custom" {
  return activePreset;
}

export function activePresetConfig(): PresetConfig {
  return activeConfig;
}

/** Applies a preset to the effective engine settings (weights, tolerance, expiry, RR). */
export function applyPresetToSettings(preset: PresetConfig, settings: typeof DEFAULT_SETTINGS): typeof DEFAULT_SETTINGS {
  return {
    ...settings,
    preferredTimeframe: preset.preferredTimeframe,
    signalTimeframes: preset.signalTimeframes,
    minScore: preset.minScore,
    minRiskReward: preset.minRiskReward,
    slAtrBuffer: preset.slAtrBuffer,
    tpR: preset.tpR,
    weights: { ...preset.weights },
    maxAtrPctOfPrice: preset.atrIdeal.max,
    minAtrPctOfPrice: preset.atrIdeal.min,
    idealAtrMinPct: preset.atrIdeal.min,
    idealAtrMaxPct: preset.atrIdeal.max,
  };
}

/** Loads presets from the database, seeding built-ins on first run. */
export async function ensurePresetsSeeded(): Promise<void> {
  for (const p of Object.values(PRESETS)) {
    await db
      .insert(tradingPresets)
      .values({
        id: p.id,
        name: p.name,
        version: p.version,
        builtIn: true,
        active: p.id === "intraday",
        configuration: p as unknown as Record<string, unknown>,
      })
      .onConflictDoNothing({ target: tradingPresets.id });
  }
}

export async function setActivePreset(id: PresetId | "custom", config?: Partial<PresetConfig>): Promise<PresetConfig> {
  await ensurePresetsSeeded();
  let next: PresetConfig;
  if (id === "custom") {
    const base = config?.id ? (PRESETS[config.id as PresetId] ?? PRESETS.intraday) : activeConfig;
    next = { ...base, ...config, id: "intraday", name: config?.name ?? "Custom", version: (config?.version ?? 1) + 1 };
    // Custom presets are persisted under a stable id so they can be re-selected.
    await db
      .insert(tradingPresets)
      .values({
        id: "custom",
        name: next.name,
        version: next.version,
        builtIn: false,
        active: true,
        configuration: next as unknown as Record<string, unknown>,
      })
      .onConflictDoUpdate({
        target: tradingPresets.id,
        set: {
          name: next.name,
          version: next.version,
          configuration: next as unknown as Record<string, unknown>,
          active: true,
          updatedAt: new Date(),
        },
      });
  } else {
    next = { ...PRESETS[id], ...(config ?? {}) };
    await db.update(tradingPresets).set({ active: false }).where(sql`true`);
    await db.update(tradingPresets).set({ active: true, updatedAt: new Date() }).where(eq(tradingPresets.id, id));
  }
  activePreset = id;
  activeConfig = next;
  // Persist the preset's risk profile into the engine settings so the stored
  // configuration never contradicts the active preset (a previous version left
  // stale scalper TP multiples in app_settings while intraday was active).
  try {
    const { saveSettings } = await import("@/lib/settings");
    await saveSettings({
      preferredTimeframe: next.preferredTimeframe,
      signalTimeframes: next.signalTimeframes,
      minScore: next.minScore,
      minRiskReward: next.minRiskReward,
      slAtrBuffer: next.slAtrBuffer,
      tpR: next.tpR,
      weights: { ...next.weights },
    });
  } catch {
    /* settings persistence is best-effort */
  }
  return next;
}

export async function loadActivePreset(): Promise<PresetConfig> {
  await ensurePresetsSeeded();
  const rows = await db.select().from(tradingPresets).where(eq(tradingPresets.active, true)).limit(1);
  if (!rows.length) return activeConfig;
  const row = rows[0];
  const cfg = row.configuration as unknown as PresetConfig;
  if (!cfg || typeof cfg !== "object") return activeConfig;
  activeConfig = cfg;
  activePreset = isPresetId(row.id) ? row.id : "custom";
  return activeConfig;
}

export async function listPresets() {
  await ensurePresetsSeeded();
  const rows = await db.select().from(tradingPresets);
  return rows.map((r) => ({
    id: r.id,
    name: r.name,
    version: r.version,
    builtIn: r.builtIn,
    active: r.active,
    configuration: r.configuration as unknown as PresetConfig,
    updatedAt: r.updatedAt,
  }));
}

export async function resetPreset(id: PresetId) {
  if (!isPresetId(id)) throw new Error(`Unknown preset ${id}`);
  await db
    .update(tradingPresets)
    .set({ configuration: PRESETS[id] as unknown as Record<string, unknown>, version: 1, updatedAt: new Date() })
    .where(eq(tradingPresets.id, id));
  if (activePreset === id) activeConfig = PRESETS[id];
  return PRESETS[id];
}

/** Minimum score that still counts as a rated signal for the active preset. */
export function minRatingScore(preset: PresetConfig): number {
  switch (preset.minRating) {
    case "A":
      return 80;
    case "B":
      return 65;
    default:
      return 50;
  }
}
