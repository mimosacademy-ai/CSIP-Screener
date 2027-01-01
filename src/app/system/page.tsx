import type { Metadata } from "next";
import { AlertsPanel } from "@/components/AlertsPanel";
import { SystemView } from "@/components/SystemView";

export const metadata: Metadata = { title: "System" };

export default function Page() {
  return <SystemView alerts={<AlertsPanel />} />;
}
