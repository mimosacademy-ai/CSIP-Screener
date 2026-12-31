import type { Metadata } from "next";
import { AllSignalsView } from "@/components/AllSignalsView";

export const metadata: Metadata = { title: "Paper trades of all signals" };

export default function Page() {
  return <AllSignalsView />;
}
