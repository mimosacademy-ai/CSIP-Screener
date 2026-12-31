"use client";

/** From reviews to patterns to tested versions. Only the operator can approve or switch a version. */
import { useState } from "react";
import type { learning } from "@/lib/queries";
import type { ForwardResult, HistoryResult } from "@/lib/learning/validate";
import { type Json, send, useApi } from "@/lib/useApi";
import { ReviewView } from "./Dossier";
import { signed, Side, tone, utc, words } from "./ui";

type Learning = Json<Awaited<ReturnType<typeof learning>>>;
type Proposal = Learning["proposals"][number];
type Act = (body: Record<string, unknown>, done: string) => Promise<void>;

const ACTIONS: Record<string, Array<{ action: string; label: string; done: string; confirm?: string }>> = {
  PROPOSED: [{ action: "validate", label: "Test on history", done: "The test has started. It takes a few minutes." }],
  BACKTESTED: [{ action: "forward", label: "Check paper evidence", done: "The stored post-proposal paper trades were checked. Replay cannot qualify." }],
  PAPER_VALIDATED: [{ action: "approve", label: "Approve", done: "Approved. It is not running yet." }],
  APPROVED: [{ action: "activate", label: "Run this version", done: "This version now runs.", confirm: "New signals will use this version from the next scan. Continue?" }],
};

export function LearningView() {
  const [testing, setTesting] = useState(false);
  const { data, error, reload } = useApi<Learning>("/api/learning", testing ? 3_000 : 20_000);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  if (data && Boolean(data.testing) !== testing) setTesting(Boolean(data.testing));
  if (!data) return <div className="page text-muted">{error ?? "Loading…"}</div>;
  const act: Act = async (body, done) => {
    const problem = await send("/api/learning", body);
    setMessage(problem ? { ok: false, text: problem } : { ok: true, text: done });
    await reload();
  };
  const locked = data.canOperate !== null;
  const seen = data.patterns.filter((p) => p.count > 0);
  const waiting = data.proposals.filter((p) => !["ACTIVE", "RETIRED"].includes(p.stage));
  return (
    <div className="page space-y-8">
      <div>
        <h1>Learning Lab</h1>
        <p className="text-muted max-w-[90ch]">
          Version {data.current.id} is running. {data.note}
        </p>
        {data.canOperate && <p className="pending">{data.canOperate}</p>}
      </div>
      {message && (
        <p role="status" className={message.ok ? "bull" : "bear"}>
          {message.text}
        </p>
      )}

      <section className="panel overflow-x-auto" tabIndex={0}>
        <h2 className="panel-title">Recurring patterns</h2>
        <p className="text-muted px-4 pb-3 max-w-[90ch]">
          {data.sample.closed} of {data.sample.needed} closed trades needed before a pattern may become a proposal.
        </p>
        {seen.length > 0 && (
          <table className="grid-table">
            <thead>
              <tr>
                <th>Pattern</th>
                <th className="num">Trades</th>
                <th className="num">Average with it</th>
                <th className="num">Average without it</th>
                <th className="num" title="Share of resamples in which trades with the pattern do worse">Worse than the rest</th>
              </tr>
            </thead>
            <tbody>
              {seen.map((p) => (
                <tr key={p.pattern}>
                  <td className="wrap">{p.label}</td>
                  <td className="num">{p.count}</td>
                  <td className={`num ${tone(p.avgR)}`}>{signed(p.avgR, 2, "R")}</td>
                  <td className={`num ${tone(p.avgROthers)}`}>{signed(p.avgROthers, 2, "R")}</td>
                  <td className="num">{p.kind === "OUTCOME" ? "Known only afterwards" : p.worse === null ? "Too few trades" : `${Math.round(p.worse * 100)}% sure`}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>

      <section className="space-y-3">
        <h2>Proposals</h2>
        {waiting.length === 0 && <p className="text-muted">None yet. The learning agent proposes one change when a pattern is clear, or you can enter your own below.</p>}
        {waiting.map((p) => (
          <ProposalCard key={p.versionId} p={p} locked={locked} testing={data.testing} act={act} />
        ))}
        <NewProposal current={data.current.params} locked={locked} act={act} />
      </section>

      <section className="panel overflow-x-auto" tabIndex={0}>
        <h2 className="panel-title">Versions</h2>
        <table className="grid-table">
          <thead>
            <tr>
              <th>Version</th>
              <th>Stage</th>
              <th>Changes</th>
              <th>Created</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {data.versions.map((v) => (
              <tr key={v.id}>
                <td className="font-semibold">{v.id}</td>
                <td>{v.stage === "ACTIVE" ? <span className="badge badge-bull">Running</span> : words(v.stage)}</td>
                <td className="wrap">
                  {Object.entries(v.params as Record<string, number>).map(([k, n]) => `${data.current.params[k as keyof typeof data.current.params]?.label ?? k} ${n}`).join(", ") || <span className="text-muted">{v.note}</span>}
                </td>
                <td className="text-muted">{utc(v.createdAt)}</td>
                <td className="num">
                  {v.stage === "RETIRED" && (v.id === data.current.rules || v.id.startsWith(`${data.current.rules}.`)) && (
                    <button className="btn" disabled={locked} onClick={() => { if (confirm(`Go back to ${v.id}? New signals will use it from the next scan.`)) void act({ action: "activate", versionId: v.id, note: "Rolled back by the operator" }, `${v.id} runs again.`); }}>
                      Roll back to this
                    </button>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        <details className="px-4 py-3">
          <summary className="cursor-pointer text-[var(--accent)]">Record of changes</summary>
          <ul className="mt-2 space-y-1">
            {data.events.map((e) => (
              <li key={e.id}>
                <span className="text-muted">{utc(e.at)}</span> {e.versionId} to {words(e.toStage).toLowerCase()} by {e.actor === "USER" ? "the operator" : "the system"}. <span className="text-muted">{e.note}</span>
              </li>
            ))}
          </ul>
        </details>
      </section>

      <section className="space-y-3">
        <h2>Reviews</h2>
        {data.reviews.length === 0 && <p className="text-muted">Every signal is reviewed once when it ends. None has ended yet.</p>}
        {data.reviews.map((r) => (
          <details key={r.id} className="panel">
            <summary className="cursor-pointer px-4 py-3">
              <span className="[&>*]:mr-2">
                <span className="font-semibold">{r.symbol.replace("USDT", "")}</span> <span>{r.tf}</span> <Side d={r.direction} />
                <span className="text-muted">
                  {words(r.kind)}, {utc(r.createdAt)}
                </span>
                <span className={tone((r.evaluation as { realizedR: number | null }).realizedR)}>{signed((r.evaluation as { realizedR: number | null }).realizedR, 2, "R")}</span>
              </span>
            </summary>
            <ReviewView review={r} />
          </details>
        ))}
      </section>
    </div>
  );
}

function ProposalCard({ p, locked, testing, act }: { p: Proposal; locked: boolean; testing: string | null; act: Act }) {
  const changes = Array.isArray(p.ruleChange) ? p.ruleChange : [p.ruleChange];
  return (
    <div className="panel p-4 space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <span className="font-semibold">{p.versionId}</span>
        <span className="badge badge-neutral">{words(p.stage)}</span>
        <span className="text-muted">
          compared with {p.baselineId}, {p.source === "USER" ? "entered by you" : "from trade reviews"}
        </span>
      </div>
      <p className="max-w-[80ch]">{p.hypothesis}</p>
      <dl className="grid sm:grid-cols-[150px_1fr] gap-x-4 gap-y-1 max-w-[90ch]">
        <dt className="text-muted">Change</dt>
        <dd>{(changes as Array<{ label: string; from: number; to: number }>).map((c) => `${c.label} from ${c.from} to ${c.to}`).join(", ")}</dd>
        <dt className="text-muted">Affects</dt>
        <dd>{p.affected}</dd>
        <dt className="text-muted">Expected benefit</dt>
        <dd>{p.expectedBenefit}</dd>
        <dt className="text-muted">Disadvantages</dt>
        <dd>{p.disadvantages}</dd>
      </dl>
      {p.runs.map((r) => (
        <Run key={r.id} r={r} />
      ))}
      {p.stage !== "REJECTED" && (
        <div className="flex flex-wrap gap-2">
          {(ACTIONS[p.stage] ?? []).map((a) => (
            <button key={a.action} className="btn btn-primary" disabled={locked || testing !== null} onClick={() => { if (!a.confirm || confirm(a.confirm)) void act({ action: a.action, versionId: p.versionId }, a.done); }}>
              {a.label}
            </button>
          ))}
          <button className="btn" disabled={locked || testing === p.versionId} onClick={() => void act({ action: "reject", versionId: p.versionId }, `${p.versionId} rejected.`)}>
            Reject
          </button>
        </div>
      )}
    </div>
  );
}

function Run({ r }: { r: Proposal["runs"][number] }) {
  const title = r.kind === "HISTORY" ? "Test on history" : "Forward paper evidence";
  if (r.status === "RUNNING") return <p className="pending">{title}: {r.progress}% done.</p>;
  if (r.status === "FAILED") return <p className="bear">{title} could not finish: {r.error}</p>;
  const res = r.result as (HistoryResult | ForwardResult) & { checks: Array<{ name: string; pass: boolean; detail: string }> };
  return (
    <details open={!r.passed}>
      <summary className="cursor-pointer">
        {title}: {r.passed ? <span className="bull">passed</span> : <span className="bear">did not pass</span>} <span className="text-muted">{utc(r.finishedAt)}</span>
      </summary>
      <ul className="mt-1">
        {res.checks.map((c) => (
          <li key={c.name} className="grid grid-cols-[18px_190px_1fr] gap-x-2">
            <span aria-label={c.pass ? "Passed" : "Not passed"} className={c.pass ? "bull" : "bear"}>
              {c.pass ? "■" : "□"}
            </span>
            <span>{c.name}</span>
            <span className="text-muted">{c.detail}</span>
          </li>
        ))}
      </ul>
    </details>
  );
}

function NewProposal({ current, locked, act }: { current: Learning["current"]["params"]; locked: boolean; act: Act }) {
  const keys = Object.keys(current) as Array<keyof typeof current>;
  const [key, setKey] = useState(keys[0]);
  const [value, setValue] = useState<number>(current[keys[0]].value);
  const [text, setText] = useState({ hypothesis: "", benefit: "", cost: "" });
  const spec = current[key];
  return (
    <details className="panel">
      <summary className="cursor-pointer px-4 py-3">Propose a change yourself</summary>
      <form
        className="px-4 pb-4 grid sm:grid-cols-2 gap-x-6 gap-y-3 max-w-[900px]"
        onSubmit={(e) => {
          e.preventDefault();
          void act({ action: "propose", params: { [key]: value }, ...text }, "Proposal saved. Nothing changes until it is tested and approved.");
        }}
      >
        <label>
          <span className="block mb-1">Parameter</span>
          <select className="w-full" value={key} onChange={(e) => { const k = e.target.value as typeof key; setKey(k); setValue(current[k].value); }}>
            {keys.map((k) => (
              <option key={k} value={k}>
                {current[k].label}
              </option>
            ))}
          </select>
        </label>
        <label>
          <span className="block mb-1">New value (now {spec.value})</span>
          <input type="number" required min={spec.min} max={spec.max} step="any" value={Number.isFinite(value) ? value : ""} onChange={(e) => setValue(e.target.valueAsNumber)} />
          <span className="block text-note text-muted mt-1">
            Between {spec.min} and {spec.max}
          </span>
        </label>
        <label className="sm:col-span-2">
          <span className="block mb-1">Why should this work?</span>
          <input className="w-full" required minLength={10} maxLength={500} value={text.hypothesis} onChange={(e) => setText({ ...text, hypothesis: e.target.value })} />
        </label>
        <label>
          <span className="block mb-1">Expected benefit</span>
          <input className="w-full" maxLength={500} value={text.benefit} onChange={(e) => setText({ ...text, benefit: e.target.value })} />
        </label>
        <label>
          <span className="block mb-1">Disadvantages</span>
          <input className="w-full" maxLength={500} value={text.cost} onChange={(e) => setText({ ...text, cost: e.target.value })} />
        </label>
        <div>
          <button className="btn btn-primary" disabled={locked}>
            Save proposal
          </button>
        </div>
      </form>
    </details>
  );
}
