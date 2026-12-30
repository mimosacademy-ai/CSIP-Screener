import { NextResponse } from "next/server";
import { getSettings, saveSettings, validateWeights } from "@/lib/settings";
import { telegramConfigured } from "@/lib/engine/alerts";
import { operatorProblem } from "@/lib/operator";
import { sanitizeSettingsPatch } from "@/lib/settings-validator";

export const dynamic = "force-dynamic";

export async function GET() {
  return NextResponse.json({ ...(await getSettings()), telegramConfigured: telegramConfigured() });
}

/**
 * Settings update. Only allowlisted keys are accepted; unknown keys and
 * out-of-range values are rejected and reported instead of being silently
 * merged into the engine configuration.
 */
export async function PUT(req: Request) {
  const problem = operatorProblem(req);
  if (problem) return NextResponse.json({ error: problem.error }, { status: problem.status });
  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
  }
  const { patch, rejected } = sanitizeSettingsPatch(body);
  const errors = validateWeights((patch.scoreWeights ?? (await getSettings()).scoreWeights) as never);
  if (rejected.length || errors.length) {
    return NextResponse.json({ error: "Settings rejected", rejected, errors }, { status: 422 });
  }
  if (Object.keys(patch).length === 0) {
    return NextResponse.json({ error: "No valid settings supplied" }, { status: 400 });
  }
  const saved = await saveSettings(patch);
  return NextResponse.json({ settings: saved, errors: [] });
}
