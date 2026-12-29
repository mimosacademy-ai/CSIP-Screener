import { NextResponse } from "next/server";
import { sharedAnswer } from "@/lib/answers";
import { overview } from "@/lib/queries";

export const dynamic = "force-dynamic";

export async function GET() {
  return NextResponse.json(await sharedAnswer("overview", overview));
}
