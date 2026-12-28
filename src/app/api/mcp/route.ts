import { createHash, timingSafeEqual } from "node:crypto";
import { NextResponse } from "next/server";
import { handleJsonRpc, MCP_PROTOCOL_VERSION, MCP_TOOLS } from "@/lib/ai/mcp";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const digest = (v: string) => createHash("sha256").update(v).digest();

/** Null when the caller may use the tools. In production they stay off until a token is set. */
export function mcpProblem(header: string | null, token = process.env.MCP_AUTH_TOKEN, production = process.env.NODE_ENV === "production"): { status: number; message: string } | null {
  if (!token) return production ? { status: 503, message: "MCP is off. Set MCP_AUTH_TOKEN on the server to turn it on." } : null;
  const given = header?.startsWith("Bearer ") ? header.slice(7) : "";
  return timingSafeEqual(digest(given), digest(token)) ? null : { status: 401, message: "Unauthorized: a valid bearer token is required" };
}

const refuse = (p: { status: number; message: string }) =>
  NextResponse.json({ jsonrpc: "2.0", id: null, error: { code: -32001, message: p.message } }, { status: p.status, headers: p.status === 401 ? { "WWW-Authenticate": "Bearer" } : {} });

export async function GET(req: Request) {
  const problem = mcpProblem(req.headers.get("authorization"));
  if (problem) return refuse(problem);
  // No event stream is offered; a browser or a check gets a short description.
  if (req.headers.get("accept")?.includes("text/event-stream")) return new Response(null, { status: 405, headers: { Allow: "POST" } });
  return NextResponse.json({ protocolVersion: MCP_PROTOCOL_VERSION, readOnly: true, tools: MCP_TOOLS.map((t) => t.name) });
}

/** JSON-RPC 2.0. All tools are read-only: no orders, no SQL, no credentials. */
export async function POST(req: Request) {
  const problem = mcpProblem(req.headers.get("authorization"));
  if (problem) return refuse(problem);
  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Invalid JSON body" } }, { status: 400 });
  }
  // A notification has no id and gets no answer.
  if (typeof body === "object" && body !== null && !("id" in body)) return new Response(null, { status: 202 });
  try {
    return NextResponse.json(await handleJsonRpc(body));
  } catch (err) {
    return NextResponse.json({ jsonrpc: "2.0", id: null, error: { code: -32603, message: (err as Error).message } }, { status: 500 });
  }
}
