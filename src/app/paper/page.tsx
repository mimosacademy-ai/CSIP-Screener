import type { Metadata } from "next";
import { PaperView } from "@/components/PaperView";

export const metadata: Metadata = { title: "Paper trades" };

export default function Page() {
  return <PaperView />;
}
