"use client";

/** What the panel knew and decided about one setup, and everything that happened to it since. */
import Link from "next/link";
import { Fragment, useState } from "react";
import type { dossier } from "@/lib/queries";
import { onlyOverLimit, type RiskCheck } from "@/lib/agents/risk";
import type { Evidence } from "@/lib/agents/types";
import type { Evaluation } from "@/lib/learning/review";
import { type Json, send, useApi } from "@/lib/useApi";
import { GateList, price, Side, signed, Stance, tone, utc, words } from "./ui";

type File = NonNullable<Json<Awaited<ReturnType<typeof dossier>>>>;
type Check = { name: string; pass: boolean; detail: string };
const NAMES: Record<string, string> = { MARKET: "Market intelligence", TECHNICAL: "Technical analyst", SMART_MONEY: "Smart money analyst", ORDER_FLOW: "Order flow analyst", TIMEFRAMES: "Timeframe analyst", RISK: "Risk manager", STRATEGIST: "Chief strategist", LEARNING: "Performance and learning" };
export const agentName = (id: string) => NAMES[id] ?? words(id);

const engine = (e: string, why?: string | null) => (e === "CLAUDE" ? "Claude" : why ? `Rules (${why})` : "Rules");
const shown = (v: Evidence["value"]) => (typeof v === "number" ? Number(v.toPrecision(5)).toString() : String(v ?? "none"));

export function Dossier({ signalId, onBack, embedded = false }: { signalId: string; onBack?: () => void; embedded?: boolean }) {
  const { data, error, reload } = useApi<File>(`/api/dossier/${encodeURIComponent(signalId)}`, 20_000);
  const [message, setMessage] = useState<string | null>(null);
  const back = onBack && (
    <button className="btn" onClick={onBack}>
      Back to signals
    </button>
  );
  if (!data) return <div className="space-y-3">{back}<p className="text-muted">{error ?? "Loading the panel's record…"}</p></div>;
  const { candidate: c, snapshot, assessments, debate, risk, events, paper, review } = data;
  const setup = snapshot?.data.setup;
  const consensus = c.consensus as { for: string[]; against: string[]; neutral: string[]; confidenceFor: number | null } | null;
  const cancel = async () => {
    setMessage((await send(`/api/dossier/${encodeURIComponent(signalId)}`, { action: "cancel" })) ?? "Signal cancelled.");
    await reload();
  };

  return (
    <div className="space-y-3">
      {!embedded && (
        <div className="flex flex-wrap items-center gap-3">
          {back}
          <h1 className="!text-title">{c.symbol.replace("USDT", "")}</h1>
          <Side d={c.direction} />
          <span className="text-muted">
            {c.tf} on {words(c.exchange)} futures, score {c.score}
          </span>
          <Link className="link" href={`/analysis/${c.symbol}`}>
            Open charts
          </Link>
        </div>
      )}
      <div className="panel p-4 flex flex-wrap gap-x-10 gap-y-4">
        <div className="flex-1 basis-96">
          <h2>{c.decision ? `Decision: ${words(c.decision).toLowerCase()}` : "Not decided yet"}</h2>
          <ul className="mt-2 space-y-1 max-w-[80ch]">
            {((c.reasons as string[] | null) ?? []).map((r) => (
              <li key={r}>{r}</li>
            ))}
          </ul>
          <p className="text-muted mt-2">
            {consensus && `${consensus.for.length} analysts for, ${consensus.against.length} against, ${consensus.neutral.length} neutral. Agreement is not evidence that a signal will work. `}
            {snapshot && `Data taken ${utc(snapshot.takenAt)} UTC from ${words(snapshot.exchange)} futures. Strategy ${c.strategyVersion}.`}
          </p>
        </div>
        {c.state === "WAITING_ENTRY" && (
          <div>
            <button className="btn" onClick={() => void cancel()}>
              Cancel this signal
            </button>
          </div>
        )}
        {message && (
          <p role="status" className="pending basis-full">
            {message}
          </p>
        )}
      </div>

      {!embedded && setup && (
        <div className="grid grid-cols-1 xl:grid-cols-2 gap-3">
          <div className="panel overflow-x-auto" tabIndex={0}>
            <h2 className="panel-title">Conditions</h2>
            <GateList gates={setup.gates} direction={c.direction} />
          </div>
          <div className="panel overflow-x-auto" tabIndex={0}>
            <h2 className="panel-title">Planned levels</h2>
            <table className="grid-table">
              <tbody>
                {(
                  [
                    ["Entry zone", `${price(setup.zoneLow)} to ${price(setup.zoneHigh)}`],
                    ["Stop", price(setup.stop)],
                    ["Targets", [setup.tp1, setup.tp2, setup.tp3].map(price).join(", ")],
                    ["Reward to risk after costs", setup.netRr === null ? "–" : setup.netRr.toFixed(2)],
                    ["Market", words(c.regime)],
                  ] as const
                ).map(([k, v]) => (
                  <tr key={k}>
                    <td className="text-muted">{k}</td>
                    <td className="num">{v}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      <div className="panel overflow-x-auto" tabIndex={0}>
        <h2 className="panel-title">Independent assessments</h2>
        {assessments.length === 0 && <p className="text-muted px-4 pb-4">None yet.</p>}
        <ul>
          {assessments.map((a) => (
            <li key={a.id} className="px-4 py-3 border-t border-[var(--border)] grid md:grid-cols-[190px_1fr] gap-x-4 gap-y-1">
              <div>
                <div className="font-semibold">{agentName(a.agent)}</div>
                <div className="flex items-center gap-2 mt-1">
                  <Stance v={a.stance} />
                  <span className="text-muted">{a.confidence} confidence</span>
                </div>
              </div>
              <div className="max-w-[90ch]">
                <p>{a.summary}</p>
                {(a.concerns as string[]).length > 0 && <p className="text-muted">Concerns: {(a.concerns as string[]).join("; ")}</p>}
                {(a.evidence as Evidence[]).length > 0 && (
                  <details className="mt-1">
                    <summary className="cursor-pointer text-[var(--accent)]">Evidence</summary>
                    <ul className="mt-1 space-y-1">
                      {(a.evidence as Evidence[]).map((e) => (
                        <li key={e.field + e.meaning}>
                          {e.meaning} <span className="text-muted">({e.field} is {shown(e.value)}, supports {words(e.supports).toLowerCase()})</span>
                        </li>
                      ))}
                    </ul>
                  </details>
                )}
                <p className="text-note text-muted mt-1">
                  {engine(a.engine, a.fallbackReason)}, {a.durationMs} ms, prompt version {a.promptVersion}
                </p>
              </div>
            </li>
          ))}
        </ul>
      </div>

      <div className="grid grid-cols-1 xl:grid-cols-2 gap-3 items-start">
        <div className="space-y-3 min-w-0">
        <div className="panel">
          <h2 className="panel-title">Debate</h2>
          <div className="px-4 pb-4">{debate ? <DebateView debate={debate} /> : <p className="text-muted">No strong disagreement, so there was no debate.</p>}</div>
        </div>
        <div className="panel overflow-x-auto" tabIndex={0}>
          <h2 className="panel-title">History</h2>
          <table className="grid-table">
            <tbody>
              {events.map((e) => (
                <tr key={e.seq}>
                  <td className="text-muted">{utc(e.at)}</td>
                  <td>{words(e.toState)}</td>
                  <td className="wrap text-muted">{e.reason}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {paper && (
          <div className="panel overflow-x-auto" tabIndex={0}>
            <h2 className="panel-title">Paper trade</h2>
            <table className="grid-table">
              <tbody>
                {(
                  [
                    ["Status", paper.status === "OVER_LIMIT" ? "Not taken: the account had reached its limits" : words(paper.outcome ?? paper.status)],
                    ["Planned entry and stop", `${price(paper.plannedEntry)} and ${price(paper.plannedStop)}`],
                    ["Assumed fill", paper.status === "OVER_LIMIT" ? "–" : paper.fillPrice === null ? "Never filled" : `${price(paper.fillPrice)} at ${utc(paper.openedAt)}`],
                    ["Exit", paper.exitPrice === null ? "–" : `${price(paper.exitPrice)} at ${utc(paper.closedAt)}`],
                    ["Costs", paper.fees === null ? "–" : `${((paper.fees ?? 0) + (paper.slippage ?? 0) + (paper.funding ?? 0)).toFixed(2)} USDT`],
                    ["Net result", paper.netPnl === null ? "–" : `${signed(paper.netPnl, 2, " USDT")} (${signed(paper.realizedR, 2, "R")})`],
                  ] as const
                ).map(([k, v]) => (
                  <tr key={k}>
                    <td className="text-muted">{k}</td>
                    <td className={`num ${k === "Net result" ? tone(paper.netPnl) : ""}`}>{v}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            {paper.ambiguous && <p className="px-4 pb-3 pending">One candle touched both the stop and a target. The stop was counted.</p>}
          </div>
        )}
        </div>
        <div className="panel overflow-x-auto" tabIndex={0}>
          <h2 className="panel-title">Risk manager {risk ? (risk.allowed ? "allowed it" : onlyOverLimit(risk.checks as RiskCheck[]) ? "found the paper account full" : "vetoed it") : ""}</h2>
          {risk ? <GateList gates={(risk.checks as Check[]).map((x) => ({ name: x.name, pass: x.pass, reason: x.detail }))} direction={c.direction} /> : <p className="text-muted px-4 pb-4">Not checked yet.</p>}
        </div>
      </div>
      {review && <ReviewView review={review} />}
    </div>
  );
}

export function DebateView({ debate }: { debate: { trigger: string; turns: unknown; summary: string } }) {
  const turns = debate.turns as Array<{ round: number; agent: string; position: string; confidence: number; counterarguments: string[]; changedFrom: string | null; engine: string }>;
  return (
    <div className="space-y-3">
      <p className="text-muted">{debate.trigger}</p>
      {turns.map((t) => (
        <div key={`${t.round}-${t.agent}`}>
          <div className="flex flex-wrap items-center gap-2">
            <span className="font-semibold">{agentName(t.agent)}</span>
            <Stance v={t.position} />
            <span className="text-muted">
              {t.confidence} confidence, round {t.round}
              {t.changedFrom ? `, moved from ${words(t.changedFrom).toLowerCase()}` : ""}, {engine(t.engine).toLowerCase()}
            </span>
          </div>
          {t.counterarguments.map((x) => (
            <p key={x} className="max-w-[80ch]">
              {x}
            </p>
          ))}
        </div>
      ))}
      <p>{debate.summary}</p>
    </div>
  );
}

export function ReviewView({ review }: { review: { kind: string; evaluation: unknown; answers: unknown; conference: unknown; createdAt: string } }) {
  const e = review.evaluation as Evaluation;
  const questions = (review.evaluation as { questions?: Array<{ question: string; answer: string }> }).questions;
  const answers = review.answers as Array<{ agent: string; worked: string; failed: string; usefulEvidence: string[]; misleadingEvidence: string[]; regimeChanged: string; entryTiming: string; stopPlacement: string; betterFilter: string }>;
  const talk = review.conference as { lesson: string; ideas: string[]; engine: string };
  const pct = (v: number | null) => (v === null ? "–" : `${Math.round(v * 100)}%`);
  return (
    <div className="panel overflow-x-auto" tabIndex={0}>
      <h2 className="panel-title">Review</h2>
      <div className="px-4 pb-4 space-y-3">
        <p className="max-w-[80ch]">{talk.lesson}</p>
        {talk.ideas.length > 0 && <p className="text-muted">Noted: {talk.ideas.join("; ")}</p>}
        {e.realizedR !== null && (
          <p className="text-muted">
            Best {signed(e.mfeR, 2, "R")}, worst {signed(e.maeR === null ? null : -Math.abs(e.maeR), 2, "R")}, open for {Math.round(e.minutes ?? 0)} minutes. Entry quality {pct(e.entryQuality)}, exit quality {pct(e.exitQuality)}. Planned reward {e.plannedRr?.toFixed(2) ?? "–"}R.
          </p>
        )}
        {questions && (
          <dl className="grid sm:grid-cols-[250px_1fr] gap-x-4 gap-y-1">
            {questions.map((q) => (
              <Fragment key={q.question}>
                <dt className="text-muted">{q.question}</dt>
                <dd>{q.answer}</dd>
              </Fragment>
            ))}
          </dl>
        )}
        <details>
          <summary className="cursor-pointer text-[var(--accent)]">Answers of each analyst</summary>
          <div className="mt-2 space-y-4">
            {answers.map((a) => (
              <div key={a.agent}>
                <h3 className="font-semibold">{agentName(a.agent)}</h3>
                <dl className="grid sm:grid-cols-[190px_1fr] gap-x-4">
                  {(
                    [
                      ["What worked", a.worked],
                      ["What failed", a.failed],
                      ["Useful evidence", a.usefulEvidence.join("; ") || "None"],
                      ["Misleading evidence", a.misleadingEvidence.join("; ") || "None"],
                      ["Did the market change", a.regimeChanged],
                      ["Entry timing", a.entryTiming],
                      ["Stop placement", a.stopPlacement],
                      ["Filter that would have helped", a.betterFilter],
                    ] as const
                  ).map(([k, v]) => (
                    <div key={k} className="contents">
                      <dt className="text-muted">{k}</dt>
                      <dd>{v}</dd>
                    </div>
                  ))}
                </dl>
              </div>
            ))}
          </div>
        </details>
      </div>
    </div>
  );
}
