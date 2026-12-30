import { NextResponse, type NextRequest } from "next/server";
import { readFilter, signalResults } from "@/lib/engine/signalResults";

export const dynamic = "force-dynamic";

/** Results of every signal. ?tf=15m|1h|4h and ?days=7|30 narrow it. */
export async function GET(req: NextRequest) {
  return NextResponse.json(await signalResults(readFilter(req.nextUrl.searchParams)));
}
