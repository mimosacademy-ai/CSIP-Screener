import { NextResponse, type NextRequest } from "next/server";
import { allSignalsAccount } from "@/lib/engine/allSignals";
import { readFilter } from "@/lib/engine/signalResults";

export const dynamic = "force-dynamic";

/** The paper account that takes every signal. ?tf=15m|1h|4h and ?days=7|30 narrow it. */
export async function GET(req: NextRequest) {
  return NextResponse.json(await allSignalsAccount(readFilter(req.nextUrl.searchParams)));
}
