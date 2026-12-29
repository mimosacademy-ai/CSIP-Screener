import { NextResponse } from "next/server";
import { systemHealth } from "@/lib/queries";

export const dynamic = "force-dynamic";

export async function GET() {
  try {
    return NextResponse.json(await systemHealth());
  } catch (err) {
    return NextResponse.json({ error: `The database did not answer: ${(err as Error).message.slice(0, 200)}` }, { status: 503 });
  }
}
