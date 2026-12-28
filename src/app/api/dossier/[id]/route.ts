import { NextResponse } from "next/server";
import { endWaiting } from "@/lib/engine/v3scanner";
import { operatorProblem } from "@/lib/operator";
import { dossier } from "@/lib/queries";

export const dynamic = "force-dynamic";
type Ctx = { params: Promise<{ id: string }> };

export async function GET(_req: Request, ctx: Ctx) {
  const found = await dossier((await ctx.params).id);
  return found ? NextResponse.json(found) : NextResponse.json({ error: "There is no panel record for this signal." }, { status: 404 });
}

/** Withdraws a signal that has not been entered. */
export async function POST(req: Request, ctx: Ctx) {
  const problem = operatorProblem(req);
  if (problem) return NextResponse.json({ error: problem.error }, { status: problem.status });
  const body = (await req.json().catch(() => ({}))) as { action?: unknown };
  if (body.action !== "cancel") return NextResponse.json({ error: "Unknown action" }, { status: 400 });
  const done = await endWaiting((await ctx.params).id, "CANCELLED", "Withdrawn by the operator before entry.");
  return done ? NextResponse.json({ ok: true }) : NextResponse.json({ error: "Only a signal that is still waiting for its entry can be cancelled." }, { status: 409 });
}
