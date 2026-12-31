import type { Metadata } from "next";
import { IntelligenceView } from "@/components/IntelligenceView";

export const metadata: Metadata = { title: "Research" };

export default function Page() {
  return <IntelligenceView />;
}
