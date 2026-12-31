import { NextResponse, type NextRequest } from "next/server";
import { readRecordFilter, signalRecords } from "@/lib/engine/signalRecords";

export const dynamic = "force-dynamic";

/** Every graded signal, newest first. ?tf=, ?show=open|won|lost|unfilled, ?symbol= and ?before= (from `next`) narrow it. */
export async function GET(req: NextRequest) {
  return NextResponse.json(await signalRecords(readRecordFilter(req.nextUrl.searchParams)));
}
