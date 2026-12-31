import { eq } from "drizzle-orm";
import { NextResponse } from "next/server";
import { db } from "@/db";
import { researchExperiments } from "@/db/schema";
import { forgetAnswers } from "@/lib/answers";
import { getEffectiveSettings } from "@/lib/engine/presets";
import { isSignalTimeframe, type Timeframe } from "@/lib/config";
import { operatorProblem } from "@/lib/operator";
import { enqueue, experiments, isMove, moveExperiment, shadowOf } from "@/lib/research/runner";
import { getSettings, saveSettings } from "@/lib/settings";

export const dynamic = "force-dynamic";

/** Every experiment, failed ones too, or one of them in full. */
export async function GET(req: Request) {
  const id = Number(new URL(req.url).searchParams.get("id"));
  if (!id) return NextResponse.json({ experiments: await experiments(100) });
  const [row] = await db.select().from(researchExperiments).where(eq(researchExperiments.id, id));
  return row ? NextResponse.json(row) : NextResponse.json({ error: "There is no such experiment" }, { status: 404 });
}

/** Starting and stopping research is the operator's. None of these can change the running strategy. */
export async function POST(req: Request) {
  const problem = operatorProblem(req);
  if (problem) return NextResponse.json({ error: problem.error }, { status: problem.status });
  const body = (await req.json().catch(() => ({}))) as Record<string, unknown>;
  const id = Number(body.id);
  try {
    let answer: { id: number | null; reason: string | null } = { id: id || null, reason: null };
    if (body.action === "enable" || body.action === "disable") await saveSettings({ research: { ...(await getSettings()).research, enabled: body.action === "enable" } });
    else if (body.action === "start") {
      if (!isSignalTimeframe(body.tf) || (body.kind !== "ABLATION" && body.kind !== "OPTIMIZE")) throw new Error("Choose a kind and one of the signal timeframes");
      const requested = body.tf as Timeframe;
      const wantsM15 = requested === "15m";
      const stored = await getSettings();
      if (wantsM15 && body.researchOptIn !== true && !stored.research.allowM15) throw new Error("M15 requires explicit research opt-in");
      const s = await getEffectiveSettings(requested, { research: wantsM15 });
      if (wantsM15 && body.researchOptIn === true) s.research = { ...s.research, allowM15: true };
      const tf = s.signalTimeframes.find((t) => t === requested);
      if (!tf) throw new Error("The requested research timeframe is not available");
      answer = await enqueue({ kind: body.kind, tf, by: "USER", settings: s, research: wantsM15 });
      if (wantsM15 && body.researchOptIn === true) await saveSettings({ research: { ...stored.research, allowM15: true } });
    } else if (body.action === "shadow") answer = await shadowOf(id, String(body.key ?? ""));
    else if (isMove(body.action)) await moveExperiment(id, body.action);
    else return NextResponse.json({ error: "Unknown action" }, { status: 400 });
    if (answer.reason) throw new Error(answer.reason);
    forgetAnswers();
    return NextResponse.json({ ok: true, id: answer.id });
  } catch (err) {
    return NextResponse.json({ error: (err as Error).message }, { status: 409 });
  }
}
