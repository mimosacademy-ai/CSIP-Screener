import { NextResponse } from "next/server";
import { opportunitiesNow } from "@/lib/engine/opportunityFeed";
import { ensureScheduler } from "@/lib/engine/scheduler";

export const dynamic = "force-dynamic";

/** Graded opportunities of the last 24 hours, with where each stands now. For reference: not published signals. */
export async function GET() {
  ensureScheduler();
  return NextResponse.json(await opportunitiesNow());
}
