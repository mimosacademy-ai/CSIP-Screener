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
  const [ready, setReady] = useState<boolean | null>(null);
  const [result, setResult] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  useEffect(() => {
    void fetch("/api/tools", { cache: "no-store" })
      .then((r) => r.json())
      .then((j) => {
        setTools((j.tools ?? []) as Tool[]);
        setReady(Boolean(j.ready));
      });
  }, []);

  const call = async (name: string, args: Record<string, unknown> = {}) => {
    setBusy(name);
    setResult(null);
    try {
      const res = await fetch("/api/tools", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ name, arguments: args }),
      });
      const j = await res.json();
      const text = j.ok ? JSON.stringify(j.data, null, 2) : (j.error ?? "The tool did not answer.");
      setResult(text);
    } catch (err) {
      setResult(`Error: ${(err as Error).message}`);
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="page space-y-6">
      <div className="max-w-[80ch]">
        <h1>Tools for Claude</h1>
        <p className="text-muted">Claude can read this system through the address /api/mcp with a bearer token. Every tool only reads: none can place an order, change a setting or run a query of its own.</p>
        {ready !== null && <p className={ready ? "bull" : "pending"}>{ready ? "A token is set, so Claude can connect." : "No token is set. Add MCP_AUTH_TOKEN on the server to let Claude connect."}</p>}
      </div>
      <div className="grid grid-cols-1 xl:grid-cols-2 gap-3">
        <div className="panel p-2 space-y-1">
          {tools.map((t) => (
            <div key={t.name} className="panel-2 p-2">
              <div className="flex items-center gap-2">
                <span className="text-[12px] font-medium">{t.title}</span>
                <code className="text-[12px] text-muted">{t.name}</code>
                <button className="btn ml-auto" onClick={() => void call(t.name, buildDefaults(t))} disabled={busy === t.name}>
                  {busy === t.name ? "Running…" : "Try"}
                </button>
              </div>
              <div className="text-[12px] text-muted mt-1 leading-relaxed">{t.description}</div>
              {Object.keys(t.inputSchema.properties ?? {}).length > 0 && (
                <div className="text-[12px] text-muted mt-1">
                  args: {Object.entries(t.inputSchema.properties).map(([k, v]) => `${k}${(t.inputSchema.required ?? []).includes(k) ? "*" : ""}`).join(", ")}
                </div>
              )}
            </div>
          ))}
        </div>
        <div className="panel p-3">
          <div className="text-muted mb-2">Answer</div>
          <pre className="text-[12px] whitespace-pre-wrap max-h-[60vh] overflow-auto">{result ?? "Choose Try on a tool to see its real answer."}</pre>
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
