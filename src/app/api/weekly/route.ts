import { NextResponse } from "next/server";
import { digestNow } from "@/lib/ops/digest";

export const dynamic = "force-dynamic";

/** The weekly report of the agents: the newest stored one, or the last seven days until there is one. */
export async function GET() {
  return NextResponse.json(await digestNow());
}
