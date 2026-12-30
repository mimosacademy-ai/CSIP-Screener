import type { Metadata } from "next";
import { BacktestView } from "@/components/BacktestView";

export const metadata: Metadata = { title: "Backtest" };

export default function Page() {
  return <BacktestView />;
}
