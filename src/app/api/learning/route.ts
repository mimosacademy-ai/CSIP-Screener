import { NextResponse } from "next/server";
import { getEffectiveSettings } from "@/lib/engine/presets";
import { propose } from "@/lib/learning/review";
import { startValidation } from "@/lib/learning/validate";
import { activeVersion, checkParams, promote, readParam, TUNABLE, type TunableKey } from "@/lib/learning/versions";
import { operatorProblem } from "@/lib/operator";
import { learning } from "@/lib/queries";

export const dynamic = "force-dynamic";

export async function GET() {
  return NextResponse.json(await learning());
}

const text = (v: unknown) => (typeof v === "string" ? v.trim().slice(0, 500) : "");

/** Every change to a version goes through here, and only for the operator. */
export async function POST(req: Request) {
  const problem = operatorProblem(req);
  if (problem) return NextResponse.json({ error: problem.error }, { status: problem.status });
  const body = (await req.json().catch(() => ({}))) as Record<string, unknown>;
  const id = text(body.versionId);
  const note = text(body.note);
  try {
    switch (body.action) {
      case "propose": {
        const { params, error } = checkParams(body.params);
        const hypothesis = text(body.hypothesis);
        if (error) throw new Error(error);
        if (!Object.keys(params).length) throw new Error("Change at least one parameter.");
        if (hypothesis.length < 10) throw new Error("Write why this should work, so the test has something to prove.");
        const [settings, running] = await Promise.all([getEffectiveSettings(), activeVersion()]);
        const changes = (Object.keys(params) as TunableKey[]).filter((k) => params[k] !== readParam(settings, k)).map((k) => ({ label: TUNABLE[k].label, from: readParam(settings, k), to: params[k] }));
        if (!changes.length) throw new Error("These values are already in use.");
        const versionId = await propose(
          {
            source: "USER", params: { ...running.params, ...params }, hypothesis, evidence: { note: "Entered by the operator" }, ruleChange: changes,
            affected: [...new Set((Object.keys(params) as TunableKey[]).map((k) => TUNABLE[k].affected))].join(", "), benefit: text(body.benefit) || "Not stated", cost: text(body.cost) || "Not stated",
          },
          running.id,
        );
        return NextResponse.json({ ok: true, versionId });
      }
      case "validate":
      case "forward": {
        const { runId, done } = await startValidation(id, body.action === "validate" ? "HISTORY" : "FORWARD");
        void done;
        return NextResponse.json({ ok: true, runId });
      }
      case "approve":
        await promote(id, "APPROVED", "USER", note || "Approved by the operator");
        return NextResponse.json({ ok: true });
      case "activate":
        await promote(id, "ACTIVE", "USER", note || "Activated by the operator");
        return NextResponse.json({ ok: true });
      case "reject":
        await promote(id, "REJECTED", "USER", note || "Rejected by the operator");
        return NextResponse.json({ ok: true });
      default:
        return NextResponse.json({ error: "Unknown action" }, { status: 400 });
    }
  } catch (err) {
    return NextResponse.json({ error: (err as Error).message }, { status: 409 });
  }
}
