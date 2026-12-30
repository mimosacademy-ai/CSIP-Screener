import type { Metadata } from "next";
import { TradeView } from "@/components/TradeView";

export const metadata: Metadata = {
  title: "Ruang trade",
  description: "Rancang dagangan anda sendiri dengan harga futures masa nyata, kiraan saiz dan semakan risiko yang diterangkan satu demi satu.",
};
export const dynamic = "force-dynamic";

export default async function Page({ searchParams }: { searchParams: Promise<{ pair?: string | string[] }> }) {
  const { pair } = await searchParams;
  return <TradeView first={typeof pair === "string" && /^[A-Z0-9]{2,30}$/.test(pair) ? pair : "BTCUSDT"} />;
}
