import { NextResponse } from "next/server";
import { coverageBrief, coverageNow } from "@/lib/coverage";
import { log } from "@/lib/health";
import { ensureScheduler } from "@/lib/engine/scheduler";

export const dynamic = "force-dynamic";

/** Market coverage, the count of what each condition stopped, and the setups that are not signals yet. */
export async function GET(req: Request) {
  ensureScheduler();
  const brief = new URL(req.url).searchParams.get("brief");
  try {
    return NextResponse.json(await (brief ? coverageBrief() : coverageNow()));
  } catch (err) {
    log("warn", "coverage-unavailable", { error: (err as Error).message });
    return NextResponse.json({ error: "The database cannot be reached. It is tried again by itself." }, { status: 503 });
  }
}
