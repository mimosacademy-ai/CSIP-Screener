import type { Metadata } from "next";
import { McpView } from "@/components/McpView";

export const metadata: Metadata = { title: "MCP tools" };

export default function Page() {
  return <McpView />;
}
