import { NextResponse } from "next/server";
import { callTool, MCP_TOOLS } from "@/lib/ai/mcp";

export const dynamic = "force-dynamic";

/** The same read-only tools for the page that lists them. Behind the app's own password, not the MCP token. */
export async function GET() {
  return NextResponse.json({ tools: MCP_TOOLS, ready: Boolean(process.env.MCP_AUTH_TOKEN) });
}

export async function POST(req: Request) {
  const body = (await req.json().catch(() => ({}))) as { name?: unknown; arguments?: unknown };
  const args = typeof body.arguments === "object" && body.arguments !== null ? (body.arguments as Record<string, unknown>) : {};
  const res = await callTool(String(body.name ?? ""), args, "page");
  return NextResponse.json(res, { status: res.ok ? 200 : 400 });
}
