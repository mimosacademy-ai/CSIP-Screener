import type { Metadata } from "next";
import { ScreenerView } from "@/components/ScreenerView";
import { fromQuery } from "@/lib/screener";

export const metadata: Metadata = { title: "Screener" };

export default async function Page({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const { filters, sort } = fromQuery(await searchParams);
  return <ScreenerView initialFilters={filters} initialSort={sort} />;
}
