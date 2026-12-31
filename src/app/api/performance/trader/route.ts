import { NextResponse } from "next/server";
import { traderAccount } from "@/lib/engine/trader";

export const dynamic = "force-dynamic";

/** The simulated account of Trader Faez. */
export async function GET() {
  return NextResponse.json(await traderAccount());
}
