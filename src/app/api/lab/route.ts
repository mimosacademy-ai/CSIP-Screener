import { NextResponse } from "next/server";
import { forgetAnswers, sharedAnswer } from "@/lib/answers";
import { isSignalTimeframe } from "@/lib/config";
import { ensureScheduler } from "@/lib/engine/scheduler";
import { act, control, type LabAction } from "@/lib/lab/control";
import { operatorProblem } from "@/lib/operator";

export const dynamic = "force-dynamic";

export async function GET() {
  ensureScheduler();
  try {
    return NextResponse.json(await sharedAnswer("lab", control));
  } catch (err) {
    return NextResponse.json({ error: `This could not be read: ${(err as Error).message.slice(0, 200)}` }, { status: 503 });
  }
}

const SWITCHES = ["enabled", "shadow", "autoPromote", "autoRollback"] as const;
function read(b: Record<string, unknown>): LabAction | null {
  if ((b.action === "activate" || b.action === "reject") && typeof b.id === "string") return { action: b.action, id: b.id };
  if (b.action === "rollback" && isSignalTimeframe(b.tf)) return { action: "rollback", tf: b.tf };
  if (b.action === "set") {
    const lab = Object.fromEntries(SWITCHES.filter((k) => typeof b[k] === "boolean").map((k) => [k, b[k]]));
    return Object.keys(lab).length ? { action: "set", lab } : null;
  }
  return null;
}

/** Approving, rejecting, going back and pausing are the operator's. */
export async function POST(req: Request) {
  const problem = operatorProblem(req);
  if (problem) return NextResponse.json({ error: problem.error }, { status: problem.status });
  const body = (await req.json().catch(() => ({}))) as Record<string, unknown>;
  const wanted = read(body);
  if (!wanted) return NextResponse.json({ error: "Unknown action" }, { status: 400 });
  try {
    const done = await act(wanted, typeof body.note === "string" ? body.note.trim().slice(0, 500) : "");
    forgetAnswers();
    return NextResponse.json({ ok: true, done });
  } catch (err) {
    return NextResponse.json({ error: (err as Error).message }, { status: 409 });
  }
}
