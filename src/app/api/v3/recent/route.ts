import { NextResponse } from "next/server";
import { recentNow } from "@/lib/engine/recent";
import { ensureScheduler } from "@/lib/engine/scheduler";
import { log } from "@/lib/health";

export const dynamic = "force-dynamic";

/** Every setup of the last 24 hours, those that formed while the server slept included. For reference, not signals. */
export async function GET() {
  ensureScheduler();
  try {
    return NextResponse.json(await recentNow());
  } catch (err) {
    log("warn", "recent-unavailable", { error: (err as Error).message });
    return NextResponse.json({ error: "The database cannot be reached. It is tried again by itself." }, { status: 503 });
  }
}
