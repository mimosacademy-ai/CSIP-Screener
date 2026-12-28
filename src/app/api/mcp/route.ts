import { NextResponse } from "next/server";
import { handleJsonRpc, MCP_TOOLS, callTool, MCP_PROTOCOL_VERSION } from "@/lib/ai/mcp";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/**
 * MCP server endpoint (JSON-RPC 2.0, read-only tools).
 *
 * Security:
 *  - only tools/list and tools/call are supported; both are read-only
 *  - optional bearer-token auth when MCP_AUTH_TOKEN is configured
 *  - every tool call is validated, rate-limited and audited
 */
function authorized(req: Request): boolean {
  const expected = process.env.MCP_AUTH_TOKEN;
  if (!expected) return true; // read-only + rate-limited when no token is set
  const header = req.headers.get("authorization") ?? "";
  return header === `Bearer ${expected}`;
}

export async function GET() {
  return NextResponse.json({
    protocolVersion: MCP_PROTOCOL_VERSION,
    serverInfo: { name: "crypto-signal-intelligence", version: "3.0.0", title: "Crypto Signal Intelligence V3" },
    readOnly: true,
    tools: MCP_TOOLS,
    auth: process.env.MCP_AUTH_TOKEN ? "bearer token required" : "open (read-only, rate limited)",
    usage: "POST JSON-RPC 2.0 { jsonrpc:'2.0', id, method:'tools/list'|'tools/call', params } to this endpoint.",
    note: "All tools are read-only. No trade execution, withdrawal, account-management, arbitrary-SQL, shell or secret-retrieval capability is exposed.",
  });
}

export async function POST(req: Request) {
  if (!authorized(req)) {
    return NextResponse.json({ jsonrpc: "2.0", id: null, error: { code: -32001, message: "Unauthorized: valid MCP_AUTH_TOKEN required" } }, { status: 401 });
  }
  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Invalid JSON body" } }, { status: 400 });
  }
  try {
    const result = await handleJsonRpc(body);
    return NextResponse.json(result);
  } catch (err) {
    return NextResponse.json({ jsonrpc: "2.0", id: null, error: { code: -32603, message: (err as Error).message } }, { status: 500 });
  }
}

/** Direct tool invocation helper (useful for debugging / tests). */
export async function PUT(req: Request) {
  if (!authorized(req)) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const body = (await req.json().catch(() => ({}))) as { tool?: string; args?: Record<string, unknown> };
  if (!body.tool) return NextResponse.json({ error: "tool is required" }, { status: 400 });
  const res = await callTool(body.tool, body.args ?? {}, "http-put");
  return NextResponse.json(res, { status: res.ok ? 200 : 400 });
}
