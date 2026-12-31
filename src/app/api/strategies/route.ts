import { NextResponse } from "next/server";
import { researchNow } from "@/lib/ops/research";

export const dynamic = "force-dynamic";

/** The register of strategies with their results, and what the agents have learned. */
export async function GET() {
  return NextResponse.json(await researchNow());
}
