import { NextResponse } from "next/server";
import { log } from "@/lib/health";
import { digestNow } from "@/lib/ops/digest";

export const dynamic = "force-dynamic";

/** The weekly report of the agents: the newest stored one, or the last seven days until there is one. */
export async function GET() {
  try {
    return NextResponse.json(await digestNow());
  } catch (err) {
    log("warn", "weekly-report", { error: (err as Error).message.slice(0, 300) });
    return NextResponse.json({ error: "The weekly report could not be read" }, { status: 503 });
  }
}
