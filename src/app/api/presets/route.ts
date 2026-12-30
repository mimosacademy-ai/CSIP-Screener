import { NextResponse } from "next/server";
import { activePresetConfig, activePresetId,  listPresets, setActivePreset, resetPreset, applyPresetToSettings } from "@/lib/engine/presets";
import { PRESETS, isPresetId, type PresetId } from "@/lib/config";
import { operatorProblem } from "@/lib/operator";
import { getSettings, saveSettings } from "@/lib/settings";

export const dynamic = "force-dynamic";

export async function GET() {
  const presets = await listPresets();
  const active = await activePresetConfig();
  return NextResponse.json({
    active: activePresetId(),
    activeConfig: active,
    presets,
    builtIn: Object.keys(PRESETS),
  });
}

/** Select / edit / reset / duplicate a preset. Persists it and applies it to the engine. */
export async function POST(req: Request) {
  const problem = operatorProblem(req);
  if (problem) return NextResponse.json({ error: problem.error }, { status: problem.status });
  const body = (await req.json().catch(() => ({}))) as {
    action?: "select" | "edit" | "reset" | "duplicate";
    id?: string;
    config?: Record<string, unknown>;
  };
  const action = body.action ?? "select";

  if (action === "select") {
    const id = body.id;
    if (id !== "custom" && !isPresetId(id)) return NextResponse.json({ error: `Unknown preset ${id}` }, { status: 400 });
    const cfg = await setActivePreset((id ?? "intraday") as PresetId | "custom");
    const settings = await getSettings();
    const applied = applyPresetToSettings(cfg, settings);
    await saveSettings({
      preferredTimeframe: applied.preferredTimeframe,
      signalTimeframes: applied.signalTimeframes,
      minScore: applied.minScore,
      minRiskReward: applied.minRiskReward,
      slAtrBuffer: applied.slAtrBuffer,
      tpR: applied.tpR,
      scoreWeights: applied.scoreWeights,
    });
    return NextResponse.json({ ok: true, active: cfg.id, config: cfg, note: "Preset applied to the engine." });
  }

  if (action === "reset") {
    if (!isPresetId(body.id)) return NextResponse.json({ error: `Unknown preset ${body.id}` }, { status: 400 });
    const cfg = await resetPreset(body.id as PresetId);
    return NextResponse.json({ ok: true, active: cfg.id, config: cfg });
  }

  if (action === "edit" || action === "duplicate") {
    const cfg = await setActivePreset("custom", body.config as never);
    const settings = await getSettings();
    const applied = applyPresetToSettings(cfg, settings);
    await saveSettings({
      minScore: applied.minScore,
      minRiskReward: applied.minRiskReward,
      slAtrBuffer: applied.slAtrBuffer,
      tpR: applied.tpR,
      scoreWeights: applied.scoreWeights,
    });
    return NextResponse.json({ ok: true, active: "custom", config: cfg, note: "Custom preset saved and versioned." });
  }

  return NextResponse.json({ error: `Unknown action ${action}` }, { status: 400 });
}
