/**
 * Trading preset service (Scalper / Intraday / Swing / custom).
 * Presets are persisted and versioned so historical results stay reproducible.
 */
import { eq, sql } from "drizzle-orm";
import { db } from "@/db";
import { tradingPresets } from "@/db/schema";
import { log } from "@/lib/health";
import { DEFAULT_SETTINGS, isActiveSignalTimeframe, isPresetId, isSignalTimeframe, PRESET_FOR, PRESETS, PRODUCTION_SIGNAL_TIMEFRAMES, SIGNAL_TIMEFRAMES, type PresetConfig, type PresetId, type Timeframe } from "@/lib/config";

const BUILTIN_IDS: PresetId[] = ["scalper", "intraday", "swing"];

let activePreset: PresetId | "custom" = "scalper";
let activeConfig: PresetConfig = PRESETS.scalper;

/** Shared by every copy of this module, so a change made through one is seen by all. */
const TTL_MS = 60_000;
type Loaded = { at: number; id: PresetId | "custom"; config: PresetConfig };
const g = globalThis as typeof globalThis & { __presetsSeeded?: boolean; __activePreset?: Loaded | null };
export const forgetActivePreset = () => {
  g.__activePreset = null;
};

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

/**
 * The preset that finds signals on a timeframe. The three built-in ones run side by side, so choosing one stops none.
 * A Custom preset takes the place of the built-in one on the timeframes it lists.
 */
export function presetForTimeframe(tf: Timeframe): { id: PresetId | "custom"; config: PresetConfig } {
  if (activePreset === "custom" && activeConfig.signalTimeframes.includes(tf)) return { id: "custom", config: activeConfig };
  if (!isSignalTimeframe(tf)) return { id: activePreset, config: activeConfig };
  const id = PRESET_FOR[tf];
  return { id, config: PRESETS[id] };
}

/** Applies a preset to the effective engine settings (weights, tolerance, expiry, RR). */
export function applyPresetToSettings(
  preset: PresetConfig,
  settings: typeof DEFAULT_SETTINGS,
  options: { research?: boolean } = {},
): typeof DEFAULT_SETTINGS {
  const research = options.research === true;
  const preferredTimeframe = research || isActiveSignalTimeframe(preset.preferredTimeframe)
    ? preset.preferredTimeframe
    : isActiveSignalTimeframe(settings.preferredTimeframe)
      ? settings.preferredTimeframe
      : DEFAULT_SETTINGS.preferredTimeframe;
  return {
    ...settings,
    preferredTimeframe,
    // A preset is not permission to add M15 to production scanning. Research
    // callers explicitly opt into the complete preset vocabulary instead.
    signalTimeframes: research
      ? preset.signalTimeframes.filter(isSignalTimeframe)
      : [...PRODUCTION_SIGNAL_TIMEFRAMES],
    opportunities: { ...settings.opportunities, ...preset.opportunities },
    minScore: preset.minScore,
    minRiskReward: preset.minRiskReward,
    slAtrBuffer: preset.slAtrBuffer,
    tpR: preset.tpR,
    scoreWeights: preset.scoreWeights ?? settings.scoreWeights,
    entryToleranceAtr: preset.entryToleranceAtr,
    entryExpiryCandles: preset.expiryCandles,
    // Outside the ideal band the score drops; beyond twice the band the setup is refused.
    maxAtrPctOfPrice: preset.atrIdeal.max * 2,
    minAtrPctOfPrice: preset.atrIdeal.min / 2,
    idealAtrMinPct: preset.atrIdeal.min,
    idealAtrMaxPct: preset.atrIdeal.max,
  };
}

/**
 * Stored settings with a preset and the active strategy version applied: what the scanner and backtest use.
 * With a timeframe it is that timeframe's own preset; without one, the preset chosen for the pages that show a single set of rules.
 */
export async function getEffectiveSettings(tf?: Timeframe, options: { research?: boolean } = {}): Promise<typeof DEFAULT_SETTINGS> {
  const { getSettings } = await import("@/lib/settings");
  const { activeVersion, withVersion } = await import("@/lib/learning/versions");
  const [base, preset, version] = await Promise.all([getSettings(), loadActivePreset(), activeVersion()]);
  return withVersion(applyPresetToSettings(tf ? presetForTimeframe(tf).config : preset, base, options), version.id, version.params);
}

/** `settings` are those of the strict strategy; `signals` are those of the graded signals, with the configuration the operator approved for them. */
export type FrameRules = Record<string, { presetId: PresetId | "custom"; preset: PresetConfig; settings: typeof DEFAULT_SETTINGS; signals: { settings: typeof DEFAULT_SETTINGS; configId: string } }>;
/** The rules of every timeframe that finds signals, all read at the same moment. */
export async function rulesByTimeframe(options: { production?: boolean } = {}): Promise<FrameRules> {
  const rules: FrameRules = {};
  const { runningConfigs, signalSettings } = await import("@/lib/lab/registry");
  const running = await runningConfigs();
  // The scanner asks for production frames explicitly. The default registry
  // retains M15 so stored research configurations remain readable and can be
  // followed by the lab; it never makes M15 a production scan frame.
  const frames = options.production ? PRODUCTION_SIGNAL_TIMEFRAMES : SIGNAL_TIMEFRAMES;
  for (const tf of frames) {
    const settings = await getEffectiveSettings(tf, { research: !options.production && tf === "15m" });
    const { id, config } = presetForTimeframe(tf);
    rules[tf] = { presetId: id, preset: config, settings, signals: { settings: signalSettings(settings, running[tf]), configId: running[tf].id } };
  }
  return rules;
}

/** Loads presets from the database, seeding built-ins on first run. */
export async function ensurePresetsSeeded(): Promise<void> {
  if (g.__presetsSeeded) return;
  for (const p of Object.values(PRESETS)) {
    await db
      .insert(tradingPresets)
      .values({
        id: p.id,
        name: p.name,
        version: p.version,
        builtIn: true,
        active: p.id === "scalper",
        configuration: p as unknown as Record<string, unknown>,
      })
      .onConflictDoUpdate({
        target: tradingPresets.id,
        set: { version: p.version, configuration: p as unknown as Record<string, unknown>, updatedAt: new Date() },
        setWhere: sql`${tradingPresets.version} < ${p.version}`,
      });
  }
  g.__presetsSeeded = true;
}

export async function setActivePreset(id: PresetId | "custom", config?: Partial<PresetConfig>): Promise<PresetConfig> {
  await ensurePresetsSeeded();
  let next: PresetConfig;
  if (id === "custom") {
    const [saved] = await db.select().from(tradingPresets).where(eq(tradingPresets.id, "custom")).limit(1);
    // Selecting reloads the saved custom preset; editing starts from whatever is active.
    const base = !config && saved ? (saved.configuration as unknown as PresetConfig) : activeConfig;
    next = { ...base, ...config, name: "Custom", version: config ? (saved?.version ?? 0) + 1 : base.version };
    await db.update(tradingPresets).set({ active: false }).where(sql`true`);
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
  forgetActivePreset();
  // Persist the preset's risk profile into the engine settings so the stored
  // configuration never contradicts the active preset (a previous version left
  // stale scalper TP multiples in app_settings while intraday was active).
  try {
    const { saveSettings } = await import("@/lib/settings");
    await saveSettings({
      ...(isActiveSignalTimeframe(next.preferredTimeframe) ? { preferredTimeframe: next.preferredTimeframe } : {}),
      signalTimeframes: [...PRODUCTION_SIGNAL_TIMEFRAMES],
      minScore: next.minScore,
      minRiskReward: next.minRiskReward,
      slAtrBuffer: next.slAtrBuffer,
      tpR: next.tpR,
      ...(next.scoreWeights ? { scoreWeights: next.scoreWeights } : {}),
    });
  } catch (err) {
    // The preset itself is stored and applies; only the copy in the settings is old.
    log("warn", "preset-settings-not-saved", { error: (err as Error).message });
  }
  return next;
}

export async function loadActivePreset(): Promise<PresetConfig> {
  const known = g.__activePreset;
  if (known && Date.now() - known.at < TTL_MS) {
    activePreset = known.id;
    return (activeConfig = known.config);
  }
  await ensurePresetsSeeded();
  const rows = await db.select().from(tradingPresets).where(eq(tradingPresets.active, true)).limit(1);
  if (!rows.length) {
    g.__presetsSeeded = false; // emptied from outside: seed again next time
    return activeConfig;
  }
  const row = rows[0];
  const cfg = row.configuration as unknown as PresetConfig;
  if (!cfg || typeof cfg !== "object") return activeConfig;
  activeConfig = cfg;
  activePreset = isPresetId(row.id) ? row.id : "custom";
  g.__activePreset = { at: Date.now(), id: activePreset, config: cfg };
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
    .set({ configuration: PRESETS[id] as unknown as Record<string, unknown>, version: PRESETS[id].version, updatedAt: new Date() })
    .where(eq(tradingPresets.id, id));
  if (activePreset === id) activeConfig = PRESETS[id];
  forgetActivePreset();
  return PRESETS[id];
}

/** Minimum score that still counts as a rated signal for the active preset. */
export function minRatingScore(preset: PresetConfig): number {
  switch (preset.minRating) {
    case "A+":
      return 90;
    case "A":
      return 80;
    default:
      return 70;
  }
}
