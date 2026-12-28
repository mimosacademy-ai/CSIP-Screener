"use client";

import { useEffect, useState } from "react";

type Tool = {
  name: string;
  title: string;
  description: string;
  inputSchema: { type: string; properties: Record<string, unknown>; required?: string[] };
};

export default function McpPage() {
  const [tools, setTools] = useState<Tool[]>([]);
  const [meta, setMeta] = useState<Record<string, unknown> | null>(null);
  const [result, setResult] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  useEffect(() => {
    void fetch("/api/mcp", { cache: "no-store" })
      .then((r) => r.json())
      .then((j) => {
        setTools((j.tools ?? []) as Tool[]);
        setMeta(j);
      });
  }, []);

  const call = async (name: string, args: Record<string, unknown> = {}) => {
    setBusy(name);
    setResult(null);
    try {
      const res = await fetch("/api/mcp", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
      });
      const j = await res.json();
      const text = j?.result?.content?.[0]?.text ?? j?.error?.message ?? JSON.stringify(j, null, 2);
      setResult(text);
    } catch (err) {
      setResult(`Error: ${(err as Error).message}`);
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="p-3 space-y-3">
      <div className="panel p-3 text-[11px]">
        <div className="text-muted uppercase tracking-wider mb-1">MCP server · read-only</div>
        <div className="text-muted">
          Protocol {String(meta?.protocolVersion ?? "")} · server {String((meta?.serverInfo as { name?: string } | undefined)?.name ?? "")} · auth{" "}
          {String(meta?.auth ?? "")}
        </div>
        <div className="text-muted mt-1">
          Tools are read-only: no order execution, no withdrawals, no account management, no arbitrary SQL, no shell or secret access. Every call is
          validated, rate-limited (60/min/tool) and audited. Set MCP_AUTH_TOKEN to require bearer authentication.
        </div>
      </div>

      <div className="grid grid-cols-1 xl:grid-cols-2 gap-3">
        <div className="panel p-2 space-y-1">
          {tools.map((t) => (
            <div key={t.name} className="panel-2 p-2">
              <div className="flex items-center gap-2">
                <span className="text-[12px] font-medium">{t.title}</span>
                <code className="text-[10px] text-muted">{t.name}</code>
                <span className="badge badge-bull">READ ONLY</span>
                <button className="btn ml-auto" onClick={() => void call(t.name, buildDefaults(t))} disabled={busy === t.name}>
                  {busy === t.name ? "Running…" : "Execute"}
                </button>
              </div>
              <div className="text-[10px] text-muted mt-1 leading-relaxed">{t.description}</div>
              {Object.keys(t.inputSchema.properties ?? {}).length > 0 && (
                <div className="text-[10px] text-muted mt-1">
                  args: {Object.entries(t.inputSchema.properties).map(([k, v]) => `${k}${(t.inputSchema.required ?? []).includes(k) ? "*" : ""}`).join(", ")}
                </div>
              )}
            </div>
          ))}
        </div>
        <div className="panel p-3">
          <div className="text-[11px] uppercase tracking-wider text-muted mb-2">Tool result</div>
          <pre className="text-[10px] whitespace-pre-wrap max-h-[60vh] overflow-auto">{result ?? "Execute a tool to inspect its real output."}</pre>
        </div>
      </div>
    </div>
  );
}

function buildDefaults(t: Tool): Record<string, unknown> {
  const args: Record<string, unknown> = {};
  for (const k of t.inputSchema.required ?? []) {
    const spec = t.inputSchema.properties[k] as { enum?: string[]; type?: string } | undefined;
    if (spec?.enum?.length) args[k] = spec.enum[0];
    else if (spec?.type === "string") args[k] = "BTCUSDT";
    else if (spec?.type === "number") args[k] = 10;
  }
  return args;
}
