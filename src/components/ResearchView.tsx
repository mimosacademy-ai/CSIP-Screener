"use client";

/** The register of strategies and what the agents have learned. Ideas, results and decisions stand apart, so that none is taken for another. */
import type { Research } from "@/lib/ops/research";
import { type Json, useApi } from "@/lib/useApi";
import { STRATEGY } from "./Opportunities";
import { Figure, signed, tone, utc, words } from "./ui";

type Data = Json<Research>;
const FRAME: Record<string, string> = { "15m": "M15", "1h": "H1", "4h": "H4" };
const r3 = (v: number | null | undefined) => signed(v, 3, "R");
const STATUS: Record<string, [string, string]> = { RUNNING: ["bull", "Running"], LAB_ONLY: ["neutral", "Lab only"], OFF: ["pending", "Switched off"] };
const count = (n: number) => n.toLocaleString("en-US");

export function ResearchView() {
  const { data, error } = useApi<Data>("/api/strategies", 60_000);
  if (!data) return <section id="strategies"><h2>Strategies</h2><p className="text-muted">{error ?? "Loading…"}</p></section>;
  return <Register data={data} />;
}

export function Register({ data }: { data: Data }) {
  const k = data.knowledge, n = (kind: string, status?: string) => k.counts.filter((c) => c.kind === kind && (!status || c.status === status)).reduce((a, c) => a + c.n, 0);
  const made = data.strategies.flatMap((s) => s.results).filter((r) => (r.alone?.low ?? -1) > 0).length, tried = data.strategies.flatMap((s) => s.results).filter((r) => r.alone).length;
  return (
    <>
      <section id="strategies" className="space-y-3">
        <h2>Strategies</h2>
        <p className="max-w-[90ch]">
          {data.count} strategies are written down. {tried ? `Each was run alone on history before the sealed period: ${made} of ${tried} results are above zero for certain after costs.` : "They have not been measured alone yet."} One that is marked lab only starts no signal.
        </p>
        <div className="panel overflow-x-auto" tabIndex={0}>
          <table className="grid-table stack-table">
            <thead><tr><th>Strategy</th><th>State</th>{data.shared.timeframes.map((tf) => <th key={tf} className="num">{FRAME[tf]} alone</th>)}<th>Live</th></tr></thead>
            <tbody>
              {data.strategies.map((s) => (
                <tr key={s.id} className="align-top">
                  <td className="wrap">
                    <span className="font-semibold">{s.model}</span> <span className="text-note text-muted">{s.label}</span>
                    {STRATEGY.en[s.id] !== s.model && <span className="block text-note text-muted">Shown on signals as {STRATEGY.en[s.id]}</span>}
                    <details>
                      <summary className="cursor-pointer text-note text-[var(--accent)]">Rule</summary>
                      <dl className="text-note mt-1 space-y-1 max-w-[60ch]">
                        {([["What", s.description], ["Assumes", s.assumes], ["Entry", s.entry], ["Invalid when", s.invalid], ["Written for", s.suits.map(words).join(", ")], ["Not for", s.avoids.map(words).join(", ")], ["Tried values", s.ranges.map((r) => `${r.label}: ${r.values.join(", ")}`).join("; ")]] as const).map(([a, b]) => <div key={a}><dt className="text-muted inline">{a}: </dt><dd className="inline">{b}</dd></div>)}
                      </dl>
                    </details>
                  </td>
                  <td><span className={`badge badge-${STATUS[s.status][0]}`}>{STATUS[s.status][1]}</span></td>
                  {s.results.map((r) => <td key={r.tf} data-k={`${FRAME[r.tf]} alone`} className={`num ${tone(r.alone?.average)}`}>{r3(r.alone?.average)}<span className="block text-note text-muted">{r.alone ? `${r3(r.alone.low)} to ${r3(r.alone.high)}, ${count(r.alone.trades)} trades` : "not measured"}</span></td>)}
                  <td data-k="Live" className="num text-note">{s.results.some((r) => r.live) ? s.results.filter((r) => r.live).map((r) => <span key={r.tf} className="block">{FRAME[r.tf]} {signed(r.live?.average, 2, "R")} <span className="text-muted">({r.live?.trades})</span></span>) : "–"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <p className="text-note text-muted max-w-[100ch]">Average per trade after costs with the range that holds the true average 19 times out of 20. {data.shared.exit} {data.shared.risk} {data.shared.judged}</p>
      </section>

      <section id="learned" className="space-y-3">
        <h2>What the agents have learned</h2>
        {k.week && <p className="max-w-[90ch]"><strong>{k.week.subject}.</strong> {k.week.text}.</p>}
        <dl className="panel p-4 grid grid-cols-2 md:grid-cols-4 gap-x-8 gap-y-4">
          <Figure k="Seen" v={String(n("OBSERVATION"))} note="observations, nothing proved" />
          <Figure k="Open ideas" v={String(n("HYPOTHESIS", "OPEN"))} note={`${n("HYPOTHESIS", "PROMISING")} did better in a trial`} />
          <Figure k="Rejected ideas" v={String(n("HYPOTHESIS", "REJECTED"))} note="tested, and not asked again" />
          <Figure k="Results and decisions" v={`${n("RESULT")} / ${n("DECISION")}`} note="never rewritten" />
        </dl>
        <div className="grid grid-cols-1 xl:grid-cols-2 gap-3 items-start">
          <Notes title="Questions waiting, costliest first" none="No open question. Ideas appear once enough signals have ended." rows={k.open.map((x) => ({ id: x.key, tf: x.tf, head: x.subject, text: x.text, foot: `${x.status === "PROMISING" ? "Did better in a trial, waits for the monthly study" : "Waits for the weekly trial"}. Cost ${signed(x.cost, 1, "R")} so far` }))} />
          <Notes title="Test results" none="None stored on this server yet." rows={k.results.map((x) => ({ id: String(x.id), tf: x.tf, head: x.subject, text: x.text, foot: `${x.dataset}${x.from && x.to ? `, ${utc(x.from).slice(0, 10)} to ${utc(x.to).slice(0, 10)}` : ""}` }))} />
          <Notes title="Decisions" none="None yet." rows={k.decisions.map((x) => ({ id: String(x.id), tf: x.tf, head: `${words(x.decision)}: ${x.subject}`, text: x.text, foot: `${utc(x.createdAt)} UTC` }))} />
          <Notes title="Seen lately" none="Nothing unusual has been written down." rows={k.observations.map((x) => ({ id: String(x.id), tf: x.tf, head: x.subject, text: x.text, foot: `${utc(x.lastAt)} UTC${x.seen > 1 ? `, seen ${x.seen} times` : ""}` }))} />
        </div>
      </section>
    </>
  );
}

function Notes({ title, none, rows }: { title: string; none: string; rows: Array<{ id: string; tf: string | null; head: string; text: string; foot: string }> }) {
  const [first, rest] = [rows.slice(0, 5), rows.slice(5)];
  const item = (r: (typeof rows)[number]) => (
    <li key={r.id}>
      <p className="font-semibold">{r.tf && <span className="text-muted">{FRAME[r.tf] ?? r.tf} </span>}{r.head}</p>
      <p className="break-words">{r.text}</p>
      <p className="text-note text-muted">{r.foot}</p>
    </li>
  );
  return (
    <div className="panel p-4 space-y-3">
      <h3 className="font-semibold">{title}</h3>
      {rows.length === 0 ? <p className="text-muted">{none}</p> : <ul className="space-y-3">{first.map(item)}</ul>}
      {rest.length > 0 && <details><summary className="cursor-pointer text-[var(--accent)]">{rest.length} more</summary><ul className="space-y-3 mt-3">{rest.map(item)}</ul></details>}
    </div>
  );
}
