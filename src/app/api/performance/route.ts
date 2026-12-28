import { NextResponse } from "next/server";
import { performance } from "@/lib/queries";

export const dynamic = "force-dynamic";

export async function GET() {
  return NextResponse.json(await performance());
}
