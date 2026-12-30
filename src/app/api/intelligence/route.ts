import { NextResponse } from "next/server";
import { sharedAnswer } from "@/lib/answers";
import { ensureScheduler } from "@/lib/engine/scheduler";
import { intelligence } from "@/lib/intel/dashboard";

export const dynamic = "force-dynamic";

export async function GET() {
  ensureScheduler();
  try {
    return NextResponse.json(await sharedAnswer("intelligence", intelligence));
  } catch (err) {
    return NextResponse.json({ error: `This could not be read: ${(err as Error).message.slice(0, 200)}` }, { status: 503 });
  }
}
