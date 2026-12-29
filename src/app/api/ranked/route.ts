import { NextResponse } from "next/server";
import { sharedAnswer } from "@/lib/answers";
import { freshness, rankedSignals, recordSentence } from "@/lib/queries";

export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  const q = new URL(req.url).searchParams;
  const get = (k: string) => q.get(k) || undefined;
  const filter = { direction: get("direction"), rating: get("rating"), exchange: get("exchange"), tf: get("tf"), validity: get("validity"), status: get("status"), signalId: get("signalId") };
  return NextResponse.json(
    await sharedAnswer(`ranked ${JSON.stringify(filter)}`, async () => {
      const [rows, fresh, record] = await Promise.all([rankedSignals(filter), freshness(), recordSentence()]);
      return { rows, freshness: fresh, record };
    }),
  );
}
