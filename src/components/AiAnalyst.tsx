"use client";

/**
 * AI Trading Analyst panel.
 * Talks to POST /api/ai/chat, which mediates OpenAI + read-only MCP tools.
 * The API key never reaches the browser. When OpenAI is unavailable the panel
 * degrades gracefully and the deterministic engine keeps working.
 */
import { useCallback, useEffect, useRef, useState } from "react";

type AiStatus = {
  enabled: boolean;
  configured: boolean;
  disabledByEnv: boolean;
  model: string;
  tools: string[];
  usageThisHour: { requests: number; tokensIn: number; tokensOut: number };
  limits: { hourlyRequestLimit: number; hourlyTokenLimit: number; maxOutputTokens: number; timeoutMs: number };
  remainingRequests: number;
  requestLimitReached: boolean;
  note: string;
};

type Turn = { role: "user" | "assistant"; content: string; toolCalls?: Array<{ tool: string; ok: boolean; durationMs: number }> };

const SUGGESTIONS = [
  "Why is the top signal rated A?",
  "Show me the strongest five SHORT signals.",
  "Which Rating A signals currently have valid entries?",
  "Is the selected signal still valid for entry?",
  "What is the historical win rate for Rating A signals?",
  "Which preset performed best?",
  "Why did a signal become MISSED_ENTRY?",
  "Explain the current scanner status.",
];

export function AiAnalyst({ contextSignalId, onClose, expanded }: { contextSignalId: string | null; onClose?: () => void; expanded?: boolean }) {
  const [status, setStatus] = useState<AiStatus | null>(null);
  const [turns, setTurns] = useState<Turn[]>([]);
  const [input, setInput] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const sessionId = useRef("");
  const endRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    void (async () => {
      try {
        const res = await fetch("/api/ai/chat", { cache: "no-store" });
        if (res.ok) {
          const j = (await res.json()) as { status: AiStatus; history: Array<{ role: string; content: string; toolCalls?: unknown }> };
          setStatus(j.status);
          setTurns((j.history ?? []).map((h) => ({ role: h.role === "assistant" ? "assistant" : "user", content: h.content })));
        }
      } catch {
        /* keep defaults */
      }
    })();
  }, []);

  useEffect(() => {
    endRef.current?.scrollIntoView({ behavior: "smooth", block: "nearest" });
  }, [turns, busy]);

  const send = useCallback(
    async (question: string) => {
      if (!question.trim() || busy) return;
      setBusy(true);
      setError(null);
      setTurns((t) => [...t, { role: "user", content: question }]);
      sessionId.current ||= `s-${Math.random().toString(36).slice(2, 8)}`;
    try {
        const res = await fetch("/api/ai/chat", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ question, sessionId: sessionId.current, contextSignalId, history: turns.slice(-8) }),
        });
        const j = (await res.json()) as { ok?: boolean; answer?: string; error?: string; toolCalls?: Turn["toolCalls"]; disabled?: boolean; reason?: string };
        setTurns((t) => [...t, { role: "assistant", content: j.answer ?? j.error ?? "No response.", toolCalls: j.toolCalls }]);
        if (res.ok) void fetch("/api/ai/chat", { cache: "no-store" }).then((r) => (r.ok ? r.json() : null)).then((s) => s && setStatus((s as { status: AiStatus }).status));
      } catch (err) {
        setError((err as Error).message);
      } finally {
        setBusy(false);
      }
    },
    [busy, contextSignalId, turns],
  );

  return (
    <div className={`flex flex-col ${expanded ? "h-[70vh]" : "h-[520px]"}`}>
      <div className="px-3 py-2 border-b border-[var(--border)] flex items-center gap-2">
        <span className="text-[13px] text-muted">AI Trading Analyst</span>
        {status && (
          <span className={`badge ${status.enabled ? "badge-bull" : "badge-pending"}`}>
            {status.enabled ? `${status.model} · ONLINE` : status.disabledByEnv ? "DISABLED" : "API KEY MISSING"}
          </span>
        )}
        {status && (
          <span className="text-[12px] text-muted" title={`limit ${status.limits.hourlyRequestLimit}/hour`}>
            {status.remainingRequests} calls left this hour
          </span>
        )}
        {contextSignalId && <span className="badge badge-neutral ml-auto">context: {contextSignalId.slice(0, 34)}</span>}
        {onClose && (
          <button className="btn ml-auto" onClick={onClose}>
            ✕
          </button>
        )}
      </div>

      {status && !status.enabled && (
        <div className="px-3 py-2 text-[12px] pending leading-relaxed border-b border-[var(--border)]">
          {status.note}
          {status.disabledByEnv ? " Enabled only when OPENAI_API_KEY is set and AI_ANALYST_DISABLED is not 1." : " Set OPENAI_API_KEY to enable."}
        </div>
      )}

      <div className="flex-1 overflow-y-auto p-3 space-y-3">
        {turns.length === 0 && (
          <div className="text-[13px] text-muted space-y-2">
            <div>
              Ask about any signal, rating, entry validity, multi-timeframe alignment or historical performance. Answers are grounded in live
              engine data through read-only MCP tools — the AI never invents prices or statistics.
            </div>
            <div className="flex flex-wrap gap-1.5 pt-1">
              {SUGGESTIONS.map((s) => (
                <button key={s} className="btn text-[12px]" onClick={() => void send(s)} disabled={busy}>
                  {s}
                </button>
              ))}
            </div>
          </div>
        )}
        {turns.map((t, i) => (
          <div key={i} className={t.role === "user" ? "text-right" : ""}>
            <div className={`inline-block text-left max-w-full px-3 py-2 rounded-lg text-[13px] leading-relaxed whitespace-pre-wrap ${t.role === "user" ? "bg-[#16324a] text-[#bfe0ff]" : "panel-2"}`}>
              {t.content}
            </div>
            {t.toolCalls && t.toolCalls.length > 0 && (
              <div className="text-[11px] text-muted mt-1 flex flex-wrap gap-1">
                {t.toolCalls.map((tc, k) => (
                  <span key={k} className={tc.ok ? "bull" : "bear"}>
                    {tc.tool} ({tc.durationMs}ms)
                  </span>
                ))}
              </div>
            )}
          </div>
        ))}
        {busy && <div className="text-[13px] text-muted">Retrieving engine data via MCP tools and analysing…</div>}
        {error && <div className="text-[13px] bear">{error}</div>}
        <div ref={endRef} />
      </div>

      <div className="p-2 border-t border-[var(--border)] flex gap-2">
        <input
          className="flex-1"
          placeholder={contextSignalId ? `Ask about ${contextSignalId.slice(0, 28)}…` : "Ask the analyst…"}
          value={input}
          onChange={(e) => setInput(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              void send(input);
              setInput("");
            }
          }}
          disabled={busy || (status ? !status.enabled : false)}
        />
        <button
          className="btn btn-primary"
          onClick={() => {
            void send(input);
            setInput("");
          }}
          disabled={busy || !input.trim() || (status ? !status.enabled : false)}
        >
          Send
        </button>
      </div>
      <div className="px-2 pb-2 text-[11px] text-muted">
        Read-only MCP tools: {status?.tools.length ?? 0}. The AI cannot place orders, access secrets or mutate data. AI output is interpretation, not a
        prediction.
      </div>
    </div>
  );
}
