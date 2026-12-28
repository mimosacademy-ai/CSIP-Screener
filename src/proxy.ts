/**
 * Password for a copy of the app that is reachable from the internet. Set
 * APP_PASSWORD to turn it on; the browser then asks for it (any user name works).
 */
import { createHash, timingSafeEqual } from "node:crypto";
import type { NextRequest } from "next/server";

export const config = { matcher: ["/((?!_next/static|_next/image|favicon.ico).*)"] };

const digest = (v: string) => createHash("sha256").update(v).digest();

export function passwordMatches(header: string | null, expected: string): boolean {
  if (!header?.startsWith("Basic ")) return false;
  const given = Buffer.from(header.slice(6), "base64").toString("utf8");
  return timingSafeEqual(digest(given.slice(given.indexOf(":") + 1)), digest(expected));
}

export function proxy(request: NextRequest) {
  const expected = process.env.APP_PASSWORD;
  if (!expected) return;
  const path = request.nextUrl.pathname;
  // The host's health check cannot sign in, and MCP clients use their own token.
  if (path === "/api/health" || (path === "/api/mcp" && process.env.MCP_AUTH_TOKEN)) return;
  if (passwordMatches(request.headers.get("authorization"), expected)) return;
  return new Response("Password required.", { status: 401, headers: { "WWW-Authenticate": 'Basic realm="Confluence", charset="UTF-8"' } });
}
