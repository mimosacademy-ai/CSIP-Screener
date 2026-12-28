import { NextResponse } from "next/server";
import { freshness, rankedSignals } from "@/lib/queries";

export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  const q = new URL(req.url).searchParams;
  const get = (k: string) => q.get(k) || undefined;
  const [rows, fresh] = await Promise.all([rankedSignals({ direction: get("direction"), rating: get("rating"), exchange: get("exchange"), tf: get("tf"), validity: get("validity"), status: get("status") }), freshness()]);
  return NextResponse.json({ rows, freshness: fresh });
}
