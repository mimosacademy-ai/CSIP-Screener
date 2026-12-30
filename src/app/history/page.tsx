import type { Metadata } from "next";
import { HistoryView } from "@/components/HistoryView";

export const metadata: Metadata = { title: "Signal history" };

export default function Page() {
  return <HistoryView />;
}
