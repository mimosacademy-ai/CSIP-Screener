import { AnalysisView } from "@/components/AnalysisView";

export const dynamic = "force-dynamic";

export default async function Page({ params }: { params: Promise<{ symbol: string }> }) {
  const { symbol } = await params;
  return <AnalysisView symbol={decodeURIComponent(symbol).toUpperCase()} />;
}
