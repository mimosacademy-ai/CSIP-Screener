import type { Metadata } from "next";
import { PerformanceView } from "@/components/PerformanceView";

export const metadata: Metadata = { title: "Performance" };

export default function Page() {
  return <PerformanceView />;
}
