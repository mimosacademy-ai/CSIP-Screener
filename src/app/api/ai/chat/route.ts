import { NextResponse } from "next/server";
import { aiChat, aiStatus, chatHistory, toolAudit } from "@/lib/ai/analyst";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export const maxDuration = 120;

export async function GET(req: Request) {
  const url = new URL(req.url);
  if (url.searchParams.get("audit") === "1") {
    return NextResponse.json(await toolAudit(60));
  }
  const sessionId = url.searchParams.get("session") ?? "default";
  const [history, status] = await Promise.all([chatHistory(sessionId, 40), Promise.resolve(aiStatus())]);
  return NextResponse.json({ status, history });
}

export async function POST(req: Request) {
  const body = (await req.json().catch(() => ({}))) as {
    question?: string;
    sessionId?: string;
    contextSignalId?: string | null;
    history?: Array<{ role: "user" | "assistant"; content: string }>;
  };
  const question = (body.question ?? "").trim();
  if (!question) return NextResponse.json({ error: "question is required" }, { status: 400 });
  if (question.length > 4000) return NextResponse.json({ error: "question too long (max 4000 chars)" }, { status: 400 });

  const result = await aiChat({
    question,
    sessionId: body.sessionId ?? "default",
    contextSignalId: body.contextSignalId ?? null,
    history: (body.history ?? []).slice(-12),
  });
  return NextResponse.json(result, { status: result.ok ? 200 : result.disabled ? 200 : 502 });
}
