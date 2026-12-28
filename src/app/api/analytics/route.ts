import { NextResponse } from "next/server";
import { ratingPerformance, signalHistory, backtestRatingPerformance } from "@/lib/engine/analytics";

export const dynamic = "force-dynamic";

/**
 * Rating performance + signal history analytics.
 * Win rate = Wins / (Wins + Losses) × 100. Expired / invalidated / missed and
 * unresolved signals are tracked separately and excluded from the denominator.
 */
export async function GET(req: Request) {
  const url = new URL(req.url);
  const presetId = url.searchParams.get("preset") ?? undefined;
  const timeframe = url.searchParams.get("tf") ?? undefined;
  const exchange = url.searchParams.get("exchange") ?? undefined;
  const from = url.searchParams.get("from") ? new Date(url.searchParams.get("from")!) : null;
  const to = url.searchParams.get("to") ? new Date(url.searchParams.get("to")!) : null;

  const perf = await ratingPerformance({ presetId, timeframe, exchange, from, to });
  const history = url.searchParams.get("history") === "1"
    ? await signalHistory({
        rating: url.searchParams.get("rating") ?? undefined,
        timeframe: url.searchParams.get("tf") ?? undefined,
        direction: url.searchParams.get("direction") ?? undefined,
        presetId: url.searchParams.get("preset") ?? undefined,
        exchange: url.searchParams.get("exchange") ?? undefined,
        symbol: url.searchParams.get("symbol") ?? undefined,
        outcome: url.searchParams.get("outcome") ?? undefined,
        from,
        to,
        limit: Number(url.searchParams.get("limit") ?? 300),
      })
    : null;
  const backtest = url.searchParams.get("backtest") === "1"
    ? await backtestRatingPerformance(Number(url.searchParams.get("backtestDays") ?? 180), (url.searchParams.get("backtestTf") ?? "15m") as "15m" | "1h" | "4h")
    : null;

  return NextResponse.json({
    performance: perf,
    history,
    backtest,
    method: perf.evaluationMethod,
    warning:
      "Rating is technical setup quality, not a probability of success. Win rates below 30 samples are flagged as small samples and must not be treated as statistically meaningful.",
  });
}
