import { NextResponse } from "next/server";
import { operations } from "@/lib/ops/view";

export const dynamic = "force-dynamic";

/** The twelve agents with the evidence of their last work, the queue, and today's cost of AI. */
export async function GET() {
  return NextResponse.json(await operations());
}
