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

export function foreignOrigin(headers: Headers): boolean {
  const origin = headers.get("origin");
  if (!origin) return false; // not a browser
  try {
    return new URL(origin).host !== (headers.get("x-forwarded-host") ?? headers.get("host"));
  } catch {
    return true;
  }
}

/** Slows down guessing: ten wrong passwords a minute per address. */
const failures = new Map<string, number[]>();
function recentFailures(address: string, now = Date.now()): number[] {
  if (failures.size > 5_000) failures.clear();
  const list = (failures.get(address) ?? []).filter((t) => now - t < 60_000);
  failures.set(address, list);
  return list;
}

export function proxy(request: NextRequest) {
  const path = request.nextUrl.pathname;
  // Browsers send the password along by themselves, so another site must not be able to use it for a change.
  if (!["GET", "HEAD", "OPTIONS"].includes(request.method) && foreignOrigin(request.headers)) return new Response("Requests from other sites are not accepted.", { status: 403 });
  const expected = process.env.APP_PASSWORD;
  if (!expected) return;
  // The host's health check cannot sign in, and MCP clients use their own token.
  if (path === "/api/health" || path === "/api/mcp") return;
  const header = request.headers.get("authorization");
  const wrong = header ? recentFailures(request.headers.get("x-forwarded-for") ?? "direct") : [];
  if (wrong.length >= 10) return new Response("Too many wrong passwords. Wait a minute.", { status: 429 });
  if (passwordMatches(header, expected)) return;
  if (header) wrong.push(Date.now());
  return new Response("Password required.", { status: 401, headers: { "WWW-Authenticate": 'Basic realm="Confluence", charset="UTF-8"' } });
}
