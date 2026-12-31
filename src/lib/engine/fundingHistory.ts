/** Public, read-only funding history loading for historical replay. */
import { fundingSettlementTime, fundingWindowsBetween, type FundingEvent } from "./funding";
import type { MarketProvider } from "@/lib/providers/types";

export type FundingHistoryResult = {
  events: FundingEvent[];
  /** False when any expected settlement is missing or has conflicting records. */
  complete: boolean;
  expectedWindows: number;
  missingWindows: number;
  warning?: string;
};

type Cleaned = { events: FundingEvent[]; conflicting: Set<number> };
const clean = (
  rows: Awaited<ReturnType<NonNullable<MarketProvider["getFundingHistory"]>>>,
  symbol: string,
  exchange: string,
  startMs: number,
  endMs: number,
): Cleaned => {
  const byTime = new Map<number, FundingEvent>();
  const conflicting = new Set<number>();
  for (const row of rows) {
    if (!Number.isFinite(row.fundingTimeMs) || !Number.isFinite(row.rate)) continue;
    const settlement = fundingSettlementTime(row.fundingTimeMs);
    if (settlement < startMs || settlement > endMs || conflicting.has(settlement)) continue;
    const previous = byTime.get(settlement);
    if (previous && previous.rate !== row.rate) {
      byTime.delete(settlement);
      conflicting.add(settlement);
    } else {
      byTime.set(settlement, { fundingTimeMs: settlement, rate: row.rate, symbol, exchange });
    }
  }
  return { events: [...byTime.values()].sort((a, b) => a.fundingTimeMs - b.fundingTimeMs), conflicting };
};

const incomplete = (provider: string, expectedWindows: number, missingWindows: number, warning: string): FundingHistoryResult => ({
  events: [], complete: false, expectedWindows, missingWindows, warning,
});

/**
 * Load public settlement records without ever using an account or order API.
 * Completeness is based on the expected UTC settlement grid, never on whether
 * the response happened to contain at least one row.
 */
export async function loadFundingHistory(
  provider: MarketProvider,
  symbol: string,
  startMs: number,
  endMs: number,
  limit?: number,
): Promise<FundingHistoryResult> {
  if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || !(endMs > startMs)) {
    return incomplete(provider.id, 0, 0, "Invalid funding-history range");
  }
  const expected = fundingWindowsBetween(startMs, endMs);
  if (!expected.length) return { events: [], complete: true, expectedWindows: 0, missingWindows: 0 };
  if (!provider.getFundingHistory) {
    return incomplete(provider.id, expected.length, expected.length, `${provider.id} has no public funding-history reader; conservative estimates are used or historical-only replay is refused.`);
  }
  try {
    // A 365-day backtest contains more than 1,000 eight-hour settlements.
    // Do not silently truncate the default request at the old fixed limit.
    const rows = await provider.getFundingHistory({ symbol, startMs, endMs, limit: limit ?? Math.max(1000, expected.length) });
    const { events, conflicting } = clean(rows, symbol, provider.id, startMs, endMs);
    const observed = new Set(events.map((event) => event.fundingTimeMs));
    const missing = expected.filter((at) => !observed.has(at) || conflicting.has(at));
    const complete = missing.length === 0;
    return {
      events,
      complete,
      expectedWindows: expected.length,
      missingWindows: missing.length,
      ...(complete ? {} : { warning: `${provider.id} returned incomplete funding history for ${symbol}: ${missing.length} of ${expected.length} expected settlements are missing or conflicting; do not treat this as observed history.` }),
    };
  } catch (error) {
    return incomplete(provider.id, expected.length, expected.length, `${provider.id} funding history unavailable (${(error as Error).message}); conservative estimates are used or historical-only replay is refused.`);
  }
}
