"use client";

/** What the system has learned about its own signals, and the switches over it. Every figure comes from a job that ran; when none did, it says so. */
import { useState } from "react";
import { SIGNAL_TIMEFRAMES } from "@/lib/config";
import type { Control } from "@/lib/lab/control";
import type { Summary } from "@/lib/lab/tally";
import { type Json, send, useApi } from "@/lib/useApi";
import { STRATEGY } from "./Opportunities";
import { ago, Figure, signed, tone, utc, words } from "./ui";

type Data = Json<Control>;
type Frame = Data["frames"][number];
type Study = NonNullable<Frame["study"]>;
type Run = (body: Record<string, unknown>) => Promise<void>;

const pct = (v: number | null | undefined, d = 0) => (v == null ? "–" : `${(v * 100).toFixed(d)}%`);
const r3 = (v: number | null | undefined) => signed(v, 3, "R");
const day = (ms: number) => new Date(ms).toISOString().slice(0, 10);
const range = (s: Pick<Summary, "low" | "high"> | null | undefined) => (s?.low == null || s.high == null ? "" : `${r3(s.low)} to ${r3(s.high)}`);
const strategy = (k: string) => STRATEGY.en[k as keyof typeof STRATEGY.en] ?? words(k);
const VERDICT: Record<string, [string, string]> = {
  VALIDATED: ["bull", "Validated"], LOSES_LESS: ["pending", "Loses less"], WATCH_ONLY: ["neutral", "Watched only"], REJECTED: ["bear", "Rejected"], INSUFFICIENT: ["pending", "Too few trades"], KEEP_CURRENT: ["neutral", "Kept the running rules"], BASELINE: ["neutral", "The rules in the code"],
};
const Verdict = ({ v }: { v: string }) => <span className={`badge badge-${VERDICT[v]?.[0] ?? "neutral"}`}>{VERDICT[v]?.[1] ?? words(v)}</span>;
const ADVICE: Record<string, [string, string]> = { KEEP: ["neutral", "Keep"], REDUCE: ["bear", "Be careful"], WATCH: ["pending", "Watching"], UNKNOWN: ["neutral", "Not known"] };
const STATE: Record<Data["activity"]["state"], [string, string]> = { RUNNING: ["bull", "Research is running"], PAUSED: ["pending", "Paused by you"], STOPPED: ["bear", "No research for over three days"], WAITING: ["pending", "Not started yet"] };
/** The key of a configuration, readable. */
const plain = (key: string) => key.replace(/; /g, ", ").replace(/=/g, " ").slice(0, 260);

export function ControlCenter() {
  const { data, error, reload } = useApi<Data>("/api/lab", 60_000);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  if (!data) return <section id="control"><h2>Control center</h2><p className="text-muted">{error ?? "Loading…"}</p></section>;
  const run: Run = async (body) => {
    setBusy(true);
    const problem = await send("/api/lab", body);
    setMessage(problem ? { ok: false, text: problem } : { ok: true, text: "Done. It is in the log below." });
    await reload();
    setBusy(false);
  };
  return <Center data={data} error={error} message={message} locked={busy || data.canOperate !== null} run={run} />;
}

export function Center({ data, error, message, locked, run }: { data: Data; error: string | null; message: { ok: boolean; text: string } | null; locked: boolean; run: Run }) {
  const [tf, setTf] = useState<string>(SIGNAL_TIMEFRAMES[0]);
  const frame = data.frames.find((f) => f.tf === tf) ?? data.frames[0];
  const a = data.activity;
  return (
    <section id="control" className="space-y-4">
      <div className="space-y-2">
        <h2>Control center</h2>
        <p className="max-w-[90ch]">
          <span className={`badge badge-${STATE[a.state][0]}`}>{STATE[a.state][1]}</span>{" "}
          {a.state === "WAITING" && "What you see came with the code. The daily job has not written a result yet. "}A job outside this server reads the public Binance archive every day, looks for reasons why signals lose, and tries other rules on the past. It can only suggest. <strong>You</strong> decide what runs, and nothing here places an order.
        </p>
        {error && <p className="pending">The last refresh failed: {error}</p>}
      </div>
      <dl className="panel p-4 grid grid-cols-2 md:grid-cols-4 gap-x-8 gap-y-4">
        <Figure k="Last diagnosis" v={a.lastDiagnosis ? `${ago(data.at - Date.parse(a.lastDiagnosis))} ago` : "–"} note={a.dataToMs ? `candles up to ${day(a.dataToMs)}` : "none yet"} />
        <Figure k="Last study" v={a.lastStudy ? `${ago(data.at - Date.parse(a.lastStudy))} ago` : "–"} note="one for each timeframe every month" />
        <Figure k="Configurations tried" v={a.compared.toLocaleString("en-US")} note={`in ${a.studies} stud${a.studies === 1 ? "y" : "ies"}`} />
        <Figure k="Good enough to watch" v={String(a.adopted)} note="passed the sealed period" />
      </dl>
      {a.error && <p className="pending">The newest results could not be read: {a.error}. What is shown is from {utc(a.stateAt)} UTC.</p>}

      <div className="panel overflow-x-auto" tabIndex={0}>
        <h3 className="panel-title">What runs now</h3>
        <table className="grid-table stack-table">
          <thead><tr><th>Timeframe</th><th>Configuration</th><th className="num">Win rate</th><th className="num">Average</th><th className="num">Profit factor</th><th className="num">Deepest fall</th><th>Advice</th></tr></thead>
          <tbody>
            {data.frames.map((f) => (
              <tr key={f.tf} className="align-top">
                <td><strong>{f.name}</strong></td>
                <td className="wrap">{f.active?.id ?? "–"}<span className="block text-note text-muted">{f.active?.changes.length || f.active?.skip.length ? "changed by an approved study" : "the rules in the code"}{f.active?.activatedAt ? `, since ${utc(f.active.activatedAt).slice(0, 10)}` : ""}</span></td>
                <td data-k="Win rate" className="num">{pct(f.pulse?.total.winRate, 1)}</td>
                <td data-k="Average" className={`num ${tone(f.pulse?.total.expectancy)}`}>{r3(f.pulse?.total.expectancy)}<span className="block text-note text-muted">{range(f.pulse?.total)}</span></td>
                <td data-k="Profit factor" className="num">{f.pulse?.total.profitFactor?.toFixed(2) ?? "–"}</td>
                <td data-k="Deepest fall" className="num">{f.pulse?.total.fall == null ? "–" : `−${f.pulse.total.fall.toFixed(0)}R`}<span className="block text-note text-muted">{f.pulse ? `in ${f.pulse.total.trades.toLocaleString("en-US")} trades` : ""}</span></td>
                <td className="wrap max-w-[46ch]"><span className={`badge badge-${ADVICE[f.advice.level][0]}`}>{ADVICE[f.advice.level][1]}</span> <span className="text-note text-muted">{f.advice.text}</span></td>
              </tr>
            ))}
          </tbody>
        </table>
        <p className="p-4 text-note text-muted">Results of the rules in the code after costs over the last ninety days, on the fifty most traded pairs of each month, with the range that holds the true average 19 times out of 20. The deepest fall is counted by week, as if every signal were taken with the same risk of 1R. Signals of the last days are left out until all of them could have ended.</p>
      </div>

      <div className="frames" role="group" aria-label="Timeframe">
        {data.frames.map((f) => <button key={f.tf} aria-pressed={f.tf === frame.tf} onClick={() => setTf(f.tf)}>{f.name}</button>)}
      </div>
      <Weaknesses f={frame} />
      {frame.study ? <LastStudy s={frame.study} name={frame.name} /> : <p className="text-muted">No study of {frame.name} has been made with the present rules.</p>}
      <Watched f={frame} lab={data.lab} locked={locked} run={run} />

      <div className="panel p-4 space-y-3">
        <h3 className="font-semibold">Switches</h3>
        {data.canOperate && <p className="pending">{data.canOperate}</p>}
        <div className="flex flex-wrap gap-3">
          <button className="btn" disabled={locked} onClick={() => void run({ action: "set", enabled: !data.lab.enabled })}>{data.lab.enabled ? "Pause: take in no new results" : "Take in new results again"}</button>
          <button className="btn" disabled={locked} onClick={() => void run({ action: "set", shadow: !data.lab.shadow })}>{data.lab.shadow ? "Turn shadow testing off" : "Turn shadow testing on"}</button>
          <button className="btn" disabled={locked} onClick={() => void run({ action: "set", autoRollback: !data.lab.autoRollback })}>{data.lab.autoRollback ? "Turn automatic rollback off" : "Turn automatic rollback on"}</button>
          <button className="btn" disabled={locked} onClick={() => void run({ action: "set", autoPromote: !data.lab.autoPromote })}>{data.lab.autoPromote ? "Ask me before anything changes" : "Allow automatic promotion"}</button>
          {data.frames.filter((f) => f.active && !f.active.id.endsWith(".0")).map((f) => <button key={f.tf} className="btn" disabled={locked} onClick={() => void run({ action: "rollback", tf: f.tf })}>Roll {f.name} back from {f.active?.id}</button>)}
        </div>
        <p className="text-note text-muted max-w-[90ch]">
          {data.lab.autoPromote ? <span className="pending">Automatic promotion is on: a validated configuration starts by itself once it passes the same checks. </span> : "Automatic promotion is off: every change waits for you. "}
          {!data.lab.shadow && <span className="pending">Shadow testing is off: no new configuration is watched. </span>}
          A change needs {data.lab.minShadowDays} days and {data.lab.minShadowTrades} trades on new candles, and must be ahead in {pct(data.lab.minAhead)} of resampled weeks, whoever asks for it.
        </p>
      </div>

      {message && <p role="status" className={message.ok ? "bull" : "bear"}>{message.text}</p>}
      <details>
        <summary className="cursor-pointer text-[var(--accent)]">Log: {data.events.length} changes and {data.history.length} studies</summary>
        <ul className="mt-2 space-y-1">
          {data.events.map((e) => <li key={e.id}><span className="text-muted">{utc(e.at)}</span> {e.configId} {e.from ? `${words(e.from).toLowerCase()} to ` : ""}{words(e.to).toLowerCase()}, by {e.actor === "USER" ? "you" : e.actor === "LAB" ? "the research job" : "the server"}. {e.note}</li>)}
          {data.history.map((h) => <li key={`${h.id}${h.at}`}><span className="text-muted">{utc(h.at)}</span> Study {h.id}: {h.compared} configurations, {words(h.verdict).toLowerCase()}. {h.reason}</li>)}
        </ul>
      </details>
    </section>
  );
}

function Weaknesses({ f }: { f: Frame }) {
  const s = f.study, a = s?.anatomy ?? f.pulse?.anatomy;
  const total = s?.total ?? f.pulse?.total;
  const own = f.ledger;
  return (
    <div className="panel">
      <h3 className="panel-title">Why {f.name} signals lose</h3>
      <div className="p-4 space-y-3">
        {!a || !total ? <p className="text-muted">Not diagnosed yet.</p> : (
          <>
            <dl className="grid grid-cols-2 md:grid-cols-4 gap-x-8 gap-y-4">
              <Figure k="Before costs" v={r3(a.gross)} cls={tone(a.gross)} note="per trade" />
              <Figure k="Costs" v={`−${a.costs.toFixed(3)}R`} note="fees, slippage and funding" />
              <Figure k="Reach the first target" v={pct(a.reachedFirst, 1)} note="a coin gives about 50%" />
              <Figure k="Losers never ahead" v={pct(a.neverRight)} note="under 0.3R at their best" />
            </dl>
            <p className="text-note text-muted">{total.trades.toLocaleString("en-US")} trades{s ? ` from ${day(s.span.fromMs)} to ${day(s.span.toMs)}` : ""}. {pct(a.gaveBack)} of those that reached the first target came back to the entry, and {pct(a.neverFilled)} of signals never filled.</p>
          </>
        )}
      </div>
      {s && s.findings.length > 0 && (
        <div className="overflow-x-auto" tabIndex={0}>
          <table className="grid-table stack-table">
            <thead><tr><th>Cause</th><th>Signals</th><th className="num">Trades</th><th className="num">Average</th><th className="num">The others</th><th>Idea that was tested</th></tr></thead>
            <tbody>
              {s.findings.slice(0, 12).map((x) => (
                <tr key={x.cause + x.group} className="align-top">
                  <td>{words(x.cause)}</td><td className="wrap">{x.cause === "WEAK_STRATEGY" ? strategy(x.group) : x.group}</td><td data-k="Trades" className="num">{x.trades.toLocaleString("en-US")}</td>
                  <td data-k="Average" className={`num ${tone(x.average)}`}>{r3(x.average)}</td><td data-k="The others" className="num">{x.share === 1 ? "–" : r3(x.rest)}</td><td className="wrap text-muted">{x.hypothesis}{x.tested ? "" : " (not testable as a rule)"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {own && (
        <div className="p-4 space-y-1">
          <h4 className="font-semibold">Recorded by this server</h4>
          <p>
            All {own.all.trades.toLocaleString("en-US")} ended signals: <span className={tone(own.all.average)}>{r3(own.all.average)}</span>, win rate {pct(own.all.winRate, 1)}. Only those whose whole time is over: {own.settled.trades ? <><span className={tone(own.settled.average)}>{r3(own.settled.average)}</span> over {own.settled.trades.toLocaleString("en-US")}, win rate {pct(own.settled.winRate, 1)}</> : "none yet"}.
          </p>
          <p className="text-note text-muted">The first figure is too dark while many signals still run, because losers end sooner. {own.counts.running} run, {own.counts.neverFilled} never filled, {own.counts.late} were recorded late because the server slept, {own.counts.lost} could not be followed to their end, {own.counts.withoutContext} are from before the full record was kept.</p>
          {own.findings.length > 0 && <p className="text-note">Largest cost so far: {own.findings.filter((x) => x.share < 1).slice(0, 3).map((x) => `${x.group.toLowerCase()} (${r3(x.average)} against ${r3(x.rest)})`).join("; ") || "no group stands out"}.</p>}
        </div>
      )}
    </div>
  );
}

function LastStudy({ s, name }: { s: Study; name: string }) {
  return (
    <div className="panel">
      <h3 className="panel-title">Last study of {name}</h3>
      <div className="p-4 space-y-3">
        <p><Verdict v={s.verdict} /> {s.reason}</p>
        <p className="text-note text-muted max-w-[100ch]">
          {utc(s.at)} UTC, {s.minutes} minutes, {s.pairs} pairs. {s.compared} configurations: {s.origins.RANDOM} random, {s.origins.FAMILY} families, {s.origins.DIAGNOSIS} from the diagnosis, {s.origins.REFINED} refined. Chosen on candles up to {day(s.span.toMs)}. {s.opened ? `One of them was then judged on ${day(s.seal.fromMs)} to ${day(s.seal.toMs)}, which no choice had seen.` : "The newest months stayed sealed, because nothing earned a look at them."}
        </p>
        {s.candidate && <p><strong>Best candidate:</strong> {[...s.candidate.changes.map((c) => `${c.label}: ${c.from} → ${c.to}`), ...(s.candidate.only.length ? [`only ${s.candidate.only.map(strategy).join(", ")}`] : []), ...(s.candidate.skip.length ? [`${s.candidate.skip.length} pairings of a strategy and a market left out`] : [])].join("; ")}</p>}
      </div>
      {s.candidate && s.sealed && (
        <div className="overflow-x-auto" tabIndex={0}>
          <table className="grid-table">
            <thead><tr><th>Before and after</th><th className="num">Running: trades</th><th className="num">Average</th><th className="num">Candidate: trades</th><th className="num">Average</th></tr></thead>
            <tbody>
              {([["Candles it was chosen on", s.before.running, s.before.candidate], ["Sealed candles", s.sealed.running, s.sealed.candidate]] as const).map(([label, x, y]) => (
                <tr key={label}><td>{label}</td><td className="num">{x.trades.toLocaleString("en-US")}</td><td className={`num ${tone(x.expectancy)}`}>{r3(x.expectancy)}</td><td className="num">{y?.trades.toLocaleString("en-US") ?? "–"}</td><td className={`num ${tone(y?.expectancy)}`}>{r3(y?.expectancy)}</td></tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {s.checks.length > 0 && <ul className="p-4 space-y-1">{s.checks.map((c) => <li key={c.name}><span className={c.pass ? "bull" : "bear"}>{c.pass ? "Passed" : "Failed"}</span> {c.name}. <span className="text-muted">{c.detail}</span></li>)}</ul>}
      <details className="p-4">
        <summary className="cursor-pointer text-[var(--accent)]">Would choosing this way have helped before? {s.folds.length} rehearsals</summary>
        <div className="overflow-x-auto mt-2" tabIndex={0}>
          <table className="grid-table">
            <thead><tr><th>Half year after</th><th>Chosen from the past alone</th><th className="num">It then made</th><th className="num">Running rules</th></tr></thead>
            <tbody>{s.folds.map((f) => <tr key={f.from} className="align-top"><td>{day(f.from)}</td><td className="wrap">{f.chosen ? plain(f.chosen) : "Nothing was clearly better"}</td><td className={`num ${tone(f.after.chosen.expectancy)}`}>{r3(f.after.chosen.expectancy)}</td><td className={`num ${tone(f.after.running.expectancy)}`}>{r3(f.after.running.expectancy)}</td></tr>)}</tbody>
            <tfoot><tr><td colSpan={2}>Together</td><td className={`num ${tone(s.walkForward.learned.expectancy)}`}>{r3(s.walkForward.learned.expectancy)}</td><td className={`num ${tone(s.walkForward.running.expectancy)}`}>{r3(s.walkForward.running.expectancy)}</td></tr></tfoot>
          </table>
        </div>
      </details>
      <details className="p-4">
        <summary className="cursor-pointer text-[var(--accent)]">Strategies, markets and scores</summary>
        <div className="grid lg:grid-cols-3 gap-6 mt-2">
          <Mini title="Kinds of strategy, each alone" rows={s.families.map((x) => [words(x.family), x.searched])} />
          <Mini title="Kinds of market" rows={s.regimes.map((x) => [words(x.name), x])} />
          <Mini title="Score of the signal" rows={[...s.scores].sort((x, y) => (x.name < y.name ? 1 : -1)).map((x) => [x.name, x])} />
        </div>
        <p className="mt-3">Best strategy in each market: {s.suited.map((x) => `${words(x.regime).toLowerCase()}, ${x.strategy ? `${strategy(x.strategy)} (${r3(x.average)} over ${x.trades})` : "none that clearly made money"}`).join("; ")}.</p>
        {s.past && <p className="mt-2">Does the past of a strategy in a market say how it does next? {s.past.helps ? "Yes, so it moves a signal in the ranking by a few points." : "Not reliably, so it is shown on a signal but gives no points."} <span className="text-muted">Best third less worst third, half year by half year: {s.past.spreads.map(r3).join(", ")}.</span></p>}
        <p className="text-note text-muted mt-2">{s.calibration.calibrated ? "The score can be read as a chance of winning." : `The score is a ranking score, not a chance of winning. ${s.calibration.note}`}</p>
      </details>
    </div>
  );
}

const Mini = ({ title, rows }: { title: string; rows: Array<[string, Pick<Summary, "trades" | "expectancy">]> }) => (
  <table className="grid-table">
    <thead><tr><th>{title}</th><th className="num">Trades</th><th className="num">Average</th></tr></thead>
    <tbody>{rows.map(([k, x]) => <tr key={k}><td>{k}</td><td className="num">{x.trades.toLocaleString("en-US")}</td><td className={`num ${tone(x.expectancy)}`}>{r3(x.expectancy)}</td></tr>)}</tbody>
  </table>
);

function Watched({ f, lab, locked, run }: { f: Frame; lab: Data["lab"]; locked: boolean; run: Run }) {
  return (
    <div className="panel p-4 space-y-3">
      <h3 className="font-semibold">Watched beside {f.active?.id ?? "the running rules"}</h3>
      {f.watched.length === 0 && <p className="text-muted max-w-[90ch]">Nothing. A configuration is watched only after it did better than the running rules on candles it was not chosen with, and none has{lab.enabled ? " so far" : " while research is paused"}.</p>}
      {f.watched.map((c) => (
        <article key={c.id} className="space-y-2">
          <p><strong>{c.id}</strong> <Verdict v={c.verdict} /> {c.reason}</p>
          <p>{[...c.changes.map((x) => `${x.label}: ${x.from} → ${x.to}`), ...(c.only.length ? [`only ${c.only.map(strategy).join(", ")}`] : []), ...(c.skip.length ? [`${c.skip.length} exclusions`] : [])].join("; ")}</p>
          <p className="text-muted">New candles: {c.forward ? `${Math.floor(c.forward.days)} days, ${c.forward.trades} trades, ${r3(c.forward.average)} against ${r3(c.forward.running)}` : "none yet"}.</p>
          <div className="flex flex-wrap items-center gap-3">
            <button className="btn btn-primary" disabled={locked || c.problem !== null} onClick={() => void run({ action: "activate", id: c.id })}>Approve and run</button>
            <button className="btn" disabled={locked} onClick={() => void run({ action: "reject", id: c.id })}>Stop watching</button>
            {c.problem && <span className="pending">{c.problem}</span>}
          </div>
        </article>
      ))}
      {f.earlier.length > 0 && <details><summary className="cursor-pointer text-[var(--accent)]">Earlier configurations</summary><ul className="mt-2 space-y-1">{f.earlier.map((c) => <li key={c.id}><strong>{c.id}</strong> {words(c.stage).toLowerCase()}. {c.reason}</li>)}</ul></details>}
    </div>
  );
}
