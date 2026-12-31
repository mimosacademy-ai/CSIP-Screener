import type { FundingRatePoint } from "./types";

/** Accumulate rates without letting a later duplicate silently replace a rate. */
export function addFundingRows(
  found: Map<number, Set<number>>,
  rows: readonly FundingRatePoint[],
  wanted: number,
): void {
  for (const row of rows) {
    const rates = found.get(row.fundingTimeMs);
    // `limit` caps distinct settlements, not conflicting records at one that
    // has already been selected.
    if (!rates && found.size >= wanted) continue;
    const next = rates ?? new Set<number>();
    next.add(row.rate);
    found.set(row.fundingTimeMs, next);
  }
}

/** Convert accumulated rates to the provider contract, oldest first. */
export function fundingRows(found: Map<number, Set<number>>): FundingRatePoint[] {
  return [...found.entries()].flatMap(([fundingTimeMs, rates]) =>
    [...rates].map((rate) => ({ fundingTimeMs, rate })),
  ).sort((a, b) => a.fundingTimeMs - b.fundingTimeMs);
}

/**
 * Shared page accumulator for funding readers.
 *
 * A page can contain duplicate settlements, so reaching `wanted` distinct
 * rows is not by itself a reason to stop. Read one more full page: a duplicate
 * of a selected settlement can occur on the next page, and the loader must be
 * able to see its conflict. Once that extra page has been read, stop even if
 * the API keeps returning full pages. Short pages and the caller's range
 * boundaries still stop earlier in the provider-specific cursor logic.
 */
export function createFundingPagination(wanted: number) {
  const found = new Map<number, Set<number>>();
  let limitPage: number | null = null;
  return {
    found,
    add(rows: readonly FundingRatePoint[], page: number): void {
      addFundingRows(found, rows, wanted);
      if (found.size >= wanted && limitPage === null) limitPage = page;
    },
    stop(page: number, rawLength: number, pageLimit: number): boolean {
      return rawLength < pageLimit || (limitPage !== null && page > limitPage);
    },
    rows(): FundingRatePoint[] {
      return fundingRows(found);
    },
  };
}
