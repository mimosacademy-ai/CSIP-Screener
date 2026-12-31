"use client";

/** The twelve agents and their tasks, and below them the panel that judges each setup. Nothing here is simulated: no run, no entry. */
import Link from "next/link";
import { useEffect, useState } from "react";
import type { agentCentre } from "@/lib/queries";
import { type Json, useApi } from "@/lib/useApi";
import { DebateView } from "./Dossier";
import { OperationsCentre } from "./OperationsCentre";
import { ago, Side, Stance, utc, words } from "./ui";

type Centre = Json<Awaited<ReturnType<typeof agentCentre>>>;

export function AgentsView() {
  const { data, error } = useApi<Centre>("/api/agents", 10_000);
  const [now, setNow] = useState(0);
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, []);
  return (
    <div className="page space-y-8">
      <OperationsCentre />
      {!data ? <p className="text-muted">{error ?? "Loading…"}</p> : <Panel data={data} now={now} />}
    </div>
  );
}

function Panel({ data, now }: { data: Centre; now: number }) {
  const { claude } = data;
  return (
    <div className="space-y-4">
      <div>
        <h2>The panel that judges a confirmed setup</h2>
        <p className="text-muted max-w-[90ch]">
          {!claude.enabled
            ? "Claude is switched off in Settings, so every judge decides by fixed rules."
            : !claude.configured
              ? "The server has no ANTHROPIC_API_KEY, so every judge decides by fixed rules."
              : `Claude reviews setups that pass every condition. ${claude.calls} calls in 24 hours, ${claude.failed} failed. About $${claude.spentTodayUsd.toFixed(2)} of today's $${claude.dailyBudgetUsd} is used.`}{" "}
          {data.note}
        </p>
      </div>

      <section className="panel overflow-x-auto" tabIndex={0}>
        <table className="grid-table stack-table">
          <thead>
            <tr>
              <th>Judge</th>
              <th>Doing now</th>
              <th>Last run</th>
              <th className="num">Runs in 24h</th>
              <th>Latest result</th>
            </tr>
          </thead>
          <tbody>
            {data.agents.map((a) => {
              const last = a.recent[0];
              return (
                <tr key={a.id} className="align-top">
                  <td className="wrap">
                    <div className="font-semibold">{a.name}</div>
                    <details>
                      <summary className="cursor-pointer text-muted">Role and data</summary>
                      <p className="mt-1 max-w-[46ch]">{a.responsibility}</p>
                      <p className="text-muted max-w-[46ch] break-words">May read: {a.dataAccess.join(", ")}</p>
                    </details>
                  </td>
                  <td className="wrap">
                    {a.task ? (
                      <span className="bull">
                        {a.task} {a.busySince && now ? `(${ago(now - a.busySince)})` : ""}
                      </span>
                    ) : a.health === "ERROR" ? (
                      <span className="bear">Last run failed: {a.lastError}</span>
                    ) : (
                      <span className="text-muted">{a.health === "NO_RUNS_YET" ? "Has not run yet" : "Idle"}</span>
                    )}
                  </td>
                  <td className="max-md:hidden!">{a.lastRunAt && now ? `${ago(now - Date.parse(a.lastRunAt))} ago` : "–"}</td>
                  <td className="num max-md:hidden!">{a.runs24h ?? "–"}</td>
                  <td className="wrap">
                    {last ? (
                      <>
                        <div className="flex flex-wrap items-center gap-2">
                          <span>
                            {last.symbol.replace("USDT", "")} {last.tf}
                          </span>
                          <Stance v={last.result} />
                          {last.confidence !== null && <span className="text-muted">{last.confidence} confidence</span>}
                        </div>
                        <p className="text-muted max-w-[70ch]">{last.summary}</p>
                        {a.recent.length > 1 && (
                          <details>
                            <summary className="cursor-pointer text-muted">Earlier</summary>
                            <ul className="space-y-1 mt-1">
                              {a.recent.slice(1).map((r) => (
                                <li key={r.signalId + r.at}>
                                  <span className="text-muted">{utc(r.at)}</span> {r.symbol.replace("USDT", "")} {r.tf} <Stance v={r.result} />
                                </li>
                              ))}
                            </ul>
                          </details>
                        )}
                      </>
                    ) : (
                      <span className="text-muted">None</span>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </section>

      <div className="grid grid-cols-1 xl:grid-cols-2 gap-3 items-start">
        <section className="panel p-4">
          <h2 className="mb-2">Latest debate</h2>
          {data.latestDebate ? (
            <>
              <p className="flex flex-wrap items-center gap-2 mb-3">
                <span className="font-semibold">{data.latestDebate.symbol.replace("USDT", "")}</span> {data.latestDebate.tf} <Side d={data.latestDebate.direction} />
                <span className="text-muted">
                  {utc(data.latestDebate.debate.createdAt)} UTC, ended as {words(data.latestDebate.decision).toLowerCase()}
                </span>
              </p>
              <DebateView debate={data.latestDebate.debate} />
            </>
          ) : (
            <p className="text-muted">No debate yet. One starts only when an analyst strongly opposes a setup that another supports.</p>
          )}
        </section>
        <section className="panel p-4">
          <h2 className="mb-2">Proposals waiting</h2>
          {data.proposals.length ? (
            <ul className="space-y-3">
              {data.proposals.map((p) => (
                <li key={p.versionId}>
                  <span className="font-semibold">{p.versionId}</span> <span className="badge badge-neutral">{words(p.stage)}</span>
                  <p className="text-muted max-w-[70ch]">{p.hypothesis}</p>
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-muted">None.</p>
          )}
          <Link className="link inline-block mt-3" href="/learning">
            Open the Learning Lab
          </Link>
        </section>
      </div>
    </div>
  );
}
