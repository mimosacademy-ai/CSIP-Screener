import { NextResponse } from "next/server";
import { log } from "@/lib/health";
import { proposalNow } from "@/lib/ops/proposal";

export const dynamic = "force-dynamic";

/** The final proposal of the agents. Approving it goes through /api/lab, which checks everything again. */
export async function GET() {
  try {
    return NextResponse.json(await proposalNow());
  } catch (err) {
    log("warn", "proposal", { error: (err as Error).message.slice(0, 300) });
    return NextResponse.json({ error: "Cadangan akhir tidak dapat dibaca" }, { status: 503 });
  }
}
