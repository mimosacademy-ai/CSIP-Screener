"use client";

/** What the system has reported: new signals, exits, scan warnings and results of the agents. The same messages go to Telegram when it is connected. */
import { useState } from "react";
import type { listAlerts } from "@/lib/engine/alerts";
import { type Json, send, useApi } from "@/lib/useApi";
import { utc } from "./ui";

type Answer = { rows: Json<Awaited<ReturnType<typeof listAlerts>>>; unread: number };
const FEW = 10;

export function AlertsPanel() {
  const { data, error, reload } = useApi<Answer>("/api/alerts?limit=60", 60_000);
  const [all, setAll] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const rows = data?.rows ?? [];
  const unread = rows.some((r) => !r.readAt);
  const read = async () => {
    setProblem(await send("/api/alerts", { all: true }));
    await reload();
  };
  return (
    <section className="panel p-4 space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2>Alerts</h2>
        {unread && (
          <button className="btn" onClick={() => void read()}>
            Mark all as read
          </button>
        )}
      </div>
      {(error || problem) && <p role="alert" className="pending">{problem ?? error}</p>}
      {data && rows.length === 0 && <p className="text-muted">None recorded yet.</p>}
      <ul className="space-y-3">
        {rows.slice(0, all ? undefined : FEW).map((a) => (
          <li key={a.id} className="grid md:grid-cols-[136px_minmax(0,1fr)] gap-x-3">
            <span className="text-muted">{utc(a.createdAt)}</span>
            <span className="min-w-0 break-words">
              <span className={`${a.readAt ? "" : "font-semibold"} ${a.severity === "critical" || a.severity === "warning" ? "pending" : ""}`}>
                {a.title}
                {!a.readAt && <span className="sr-only"> (unread)</span>}
              </span>
              <span className="block text-muted whitespace-pre-line">{a.message}</span>
            </span>
          </li>
        ))}
      </ul>
      {rows.length > FEW && (
        <button className="btn" aria-expanded={all} onClick={() => setAll(!all)}>
          {all ? "Show fewer" : `Show all ${rows.length}`}
        </button>
      )}
    </section>
  );
}
