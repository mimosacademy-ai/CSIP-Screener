import type { Metadata } from "next";
import { AnalysisView } from "@/components/AnalysisView";

export const dynamic = "force-dynamic";

type Props = { params: Promise<{ symbol: string }> };

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  return { title: `${decodeURIComponent((await params).symbol).toUpperCase()} charts` };
}

export default async function Page({ params }: Props) {
  const { symbol } = await params;
  return <AnalysisView symbol={decodeURIComponent(symbol).toUpperCase()} />;
}
