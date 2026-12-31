"use client";

/** The twelve agents. Nobody is shown as active without a stored run or work that is going on now. */
import { useState } from "react";
import type { Operations } from "@/lib/ops/view";
import { type Json, useApi } from "@/lib/useApi";
import { ago, Figure, utc, words } from "./ui";

type Data = Json<Operations>;
type Agent = Data["agents"][number];
const STATE: Record<Agent["state"], [string, string]> = { WORKING: ["bull", "Working"], READY: ["neutral", "Ready"], RETRYING: ["pending", "Trying again"], ERROR: ["bear", "Last task failed"], NOT_RUN: ["neutral", "Has not run yet"] };
const EVERY: Record<string, string> = { CHECK: "every quarter of an hour", SUMMARY: "every hour", DAY: "every day", WEEK: "every week" };

/** Numbers and short texts of a result, readable. What is nested deeper stays in the database. */
export function evidence(result: unknown): string[] {
  if (typeof result !== "object" || result === null) return [];
  const say = (v: unknown): string | null => (v === null || v === "" ? null : typeof v === "number" ? v.toLocaleString("en-US", { maximumFractionDigits: 3 }) : typeof v === "boolean" ? (v ? "yes" : "no") : typeof v === "string" ? (/^\d{4}-\d\d-\d\dT/.test(v) ? `${utc(v)} UTC` : v) : null);
  return Object.entries(result).flatMap(([k, v]) => {
    const name = k.replace(/([A-Z0-9]+)/g, " $1").toLowerCase();
    if (Array.isArray(v)) return v.every((x) => typeof x === "string") ? (v.length ? [`${name}: ${v.slice(0, 4).join("; ")}${v.length > 4 ? ` and ${v.length - 4} more` : ""}`] : []) : [`${name}: ${v.length}`];
    if (typeof v === "object" && v !== null) { const inner = Object.entries(v).flatMap(([a, b]) => { const x = say(b); return x === null ? [] : [`${a.replace(/([A-Z]+)/g, " $1").toLowerCase()} ${x}`]; }); return inner.length ? [`${name}: ${inner.join(", ")}`] : []; }
    const x = say(v);
    return x === null ? [] : [k === "text" ? x : `${name}: ${x}`];
  });
}

export function OperationsCentre() {
  const { data, error } = useApi<Data>("/api/operations", 15_000);
  if (!data) return <section><h1>Agents</h1><p className="text-muted">{error ?? "Loading…"}</p></section>;
  return <Centre data={data} error={error} />;
}

export function Centre({ data, error }: { data: Data; error: string | null }) {
  const [open, setOpen] = useState<string | null>(null);
  const { totals: t, ai } = data;
  const proven = data.agents.filter((a) => a.lastSuccessAt !== null).length;
  const broken = data.agents.filter((a) => a.state === "ERROR").length;
  return (
    <section className="space-y-4" aria-label="Agent operations">
      <div>
        <h1>{broken ? `${broken} of ${data.agents.length} agents need attention` : t.working ? `${t.working} of ${data.agents.length} agents working` : `${proven} of ${data.agents.length} agents have done their work`}</h1>
        <p className="text-muted max-w-[90ch]">
          An agent here is code with one task and fixed limits. They share this server, keep their tasks in the database and work by fixed rules{ai.enabled ? "; Claude may add an opinion on a setup" : ""}. None of them can place an order.
        </p>
        {error && <p className="pending">The last refresh failed: {error}</p>}
        {!data.enabled && <p className="pending">Scheduled work is switched off in Settings.</p>}
      </div>
      <dl className="panel p-4 grid grid-cols-2 md:grid-cols-4 gap-x-8 gap-y-4">
        <Figure k="Tasks done in 24 hours" v={String(t.done)} note={t.missed ? `${t.missed} replaced by a newer one` : "none left behind"} />
        <Figure k="Failed" v={String(t.failed)} cls={t.failed ? "bear" : ""} note={`after ${data.limits.attempts} attempts`} />
        <Figure k="Waiting" v={String(data.queue.length)} note={data.research ? `and ${data.research} experiments` : "one runs at a time"} />
        <Figure k="AI cost today" v={`$${ai.spentTodayUsd.toFixed(2)}`} note={ai.enabled ? `of at most $${ai.budgetUsd}` : "Claude is switched off"} />
      </dl>
      <div className="panel overflow-x-auto" tabIndex={0}>
        <table className="grid-table stack-table">
          <thead><tr><th>Agent</th><th>Status</th><th className="num">Last success</th><th className="num">Done / failed, 24h</th><th>What it found last</th></tr></thead>
          <tbody>
            {data.agents.map((a) => {
              const last = a.jobs.filter((j) => j.last?.status === "DONE").sort((x, y) => (y.last?.at ?? 0) - (x.last?.at ?? 0))[0];
              const found = last ? evidence(last.last?.result).slice(0, 4).join(". ") : a.constant?.text;
              return (
                <tr key={a.id} className="align-top">
                  <td className="wrap">
                    <span className="font-semibold">{a.name}</span>
                    <span className="block text-note text-muted max-w-[48ch]">{a.mission}</span>
                    <button className="link text-note" aria-expanded={open === a.id} onClick={() => setOpen(open === a.id ? null : a.id)}>{open === a.id ? "Less" : "Tasks and limits"}</button>
                    {open === a.id && (
                      <div className="mt-2 space-y-2 text-note max-w-[60ch]">
                        <p>{a.limit}</p>
                        {a.constant && <p>With every scan: {a.constant.text}, {utc(a.constant.at)} UTC</p>}
                        {a.jobs.map((j) => <p key={j.job}>{j.objective}, {EVERY[j.every]}. Next after {utc(j.nextAt)} UTC. {j.last ? `Last ${j.last.status === "DONE" ? "done" : "failed"} ${utc(j.last.at)} in ${j.last.durationMs ?? 0} ms${j.last.error ? `: ${j.last.error}` : ""}` : "Not done yet"}.</p>)}
                        <p className="text-muted break-words">Code: {a.modules.join(", ")}</p>
                      </div>
                    )}
                  </td>
                  <td className="wrap"><span className={`badge badge-${STATE[a.state][0]}`}>{STATE[a.state][1]}</span>{(a.task ?? a.error) && <span className="block text-note text-muted">{a.task ?? a.error}</span>}</td>
                  <td data-k="Last success" className="num">{a.lastSuccessAt ? `${ago(data.at - a.lastSuccessAt)} ago` : "–"}</td>
                  <td data-k="Done / failed, 24h" className="num">{a.jobs.length ? `${a.tasks24h.done} / ${a.tasks24h.failed}` : "with scans"}</td>
                  <td className="wrap text-note text-muted max-w-[60ch]">{found || (a.event ? `${words(a.event.type)}${a.event.subject ? `: ${a.event.subject}` : ""}` : "Nothing yet")}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      {data.queue.length > 0 && (
        <div className="panel overflow-x-auto" tabIndex={0}>
          <h2 className="panel-title">Queue</h2>
          <table className="grid-table"><thead><tr><th>Task</th><th>State</th><th className="num">Attempt</th><th>Not before (UTC)</th></tr></thead>
            <tbody>{data.queue.map((q) => <tr key={q.job + q.nextAt}><td className="wrap">{q.objective}{q.error && <span className="block text-note pending">{q.error}</span>}</td><td>{words(q.status)}</td><td className="num">{q.attempts}</td><td>{utc(q.nextAt)}</td></tr>)}</tbody>
          </table>
        </div>
      )}
      <details>
        <summary className="cursor-pointer text-[var(--accent)]">Last {data.events.length} events</summary>
        <ul className="mt-2 space-y-1">{data.events.map((e) => <li key={e.id}><span className="text-muted">{utc(e.at)}</span> {words(e.type)}{e.subject ? `: ${e.subject}` : ""}</li>)}</ul>
      </details>
    </section>
  );
}
