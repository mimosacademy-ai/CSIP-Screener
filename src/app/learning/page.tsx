import type { Metadata } from "next";
import { LearningView } from "@/components/LearningView";

export const metadata: Metadata = { title: "Learning Lab" };

export default function Page() {
  return <LearningView />;
}
