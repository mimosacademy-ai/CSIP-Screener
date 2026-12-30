"use client";

/** The market, the open signals, the nine roles, research, results and the server on one page. Every number has a source on the server; what is not known says so. */
import Link from "next/link";
import { useState } from "react";
import { ControlCenter } from "./ControlCenter";
import type { Intelligence } from "@/lib/intel/dashboard";
import type { Breadth } from "@/lib/intel/market";
import { type Json, send, useApi } from "@/lib/useApi";
import { ago, Figure, Side, signed, tone, utc, Validity, words } from "./ui";

type Data = Json<Intelligence>;
type Act = (body: Record<string, unknown>, done: string) => Promise<void>;
const SECTIONS = [["control", "Control center"], ["market", "Market"], ["signals", "Signals"], ["agents", "Agents"], ["lab", "Strategy lab"], ["results", "Results"], ["system", "System"]] as const;
const LEVEL: Record<string, string> = { GOOD: "bull", FAIR: "pending", POOR: "bear", UNKNOWN: "neutral" };
const pct = (v: number | null | undefined) => (v == null ? "–" : `${Math.round(v * 100)}%`);
const r3 = (v: number | null | undefined) => signed(v, 3, "R");

export function IntelligenceView() {
  const { data, error, reload } = useApi<Data>("/api/intelligence", 30_000);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  if (!data) return <div className="page text-muted">{error ?? "Loading…"}</div>;
  const act: Act = async (body, done) => {
    const problem = await send("/api/research", body);
    setMessage(problem ? { ok: false, text: problem } : { ok: true, text: done });
    await reload();
  };
  return (
    <div className="page space-y-10">
      <div className="space-y-2">
        <h1>{headline(data)}</h1>
        <p className="text-muted">Read at {utc(data.at)} UTC. {error ? <span className="pending">The last refresh failed: {error}</span> : null}</p>
        <nav aria-label="On this page" className="flex flex-wrap gap-x-5 gap-y-1">
          {SECTIONS.map(([id, label]) => <a key={id} className="link" href={`#${id}`}>{label}</a>)}
        </nav>
      </div>
      <ControlCenter />
      <Market m={data.market} />
      <Signals s={data.signals} />
      <Agents a={data.agents} at={Date.parse(data.at)} />
      {message && <p role="status" className={message.ok ? "bull" : "bear"}>{message.text}</p>}
      <Lab lab={data.lab} act={act} />
      <Results p={data.performance} />
      <System s={data.system} f={data.market.freshness} exchange={data.market.exchange} />
    </div>
  );
}

function headline(d: Data): string {
  if (d.market.freshness.stale) return "Market data is out of date";
  const tf = d.lab.timeframes.at(-1) as string;
  const btc = d.market.state?.btc[tf as keyof NonNullable<Data["market"]["state"]>["btc"]];
  return btc ? `Bitcoin on ${tf}: ${words(btc.regime).toLowerCase()}` : "Waiting for the first scan";
}

function Market({ m }: { m: Data["market"] }) {
  const btc = Object.entries(m.state?.btc ?? {});
  const breadth = Object.entries(m.state?.breadth ?? {}) as Array<[string, Breadth]>;
  return (
    <section id="market" className="space-y-3">
      <h2>Market</h2>
      {!m.state && <p className="text-muted">The first scan since the server woke has not finished.</p>}
      {btc.length > 0 && (
        <div className="panel overflow-x-auto" tabIndex={0}>
          <h3 className="panel-title">Bitcoin</h3>
          <table className="grid-table min-w-[720px]">
            <thead><tr><th>Timeframe</th><th>Regime</th><th className="num">Settled</th><th>For</th><th>Evidence</th></tr></thead>
            <tbody>
              {btc.map(([tf, b]) => (
                <tr key={tf} className="align-top">
                  <td>{tf}</td>
                  <td>{words(b.regime)}{b.transition && <span className="block text-note pending">{words(b.transition.to)} seen {b.transition.seen} of {b.transition.needed} candles</span>}</td>
                  <td className="num">{b.confidence} of 100</td>
                  <td>{b.bars} candles</td>
                  <td className="wrap text-muted">{b.evidence.join(". ")}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {breadth.length > 0 && (
        <div className="panel overflow-x-auto" tabIndex={0}>
          <h3 className="panel-title">All pairs</h3>
          <table className="grid-table min-w-[720px]">
            <thead><tr><th>Timeframe</th><th className="num">Charts</th><th className="num">Rising</th><th className="num">Falling</th><th className="num">Above EMA200</th><th>Regimes</th></tr></thead>
            <tbody>
              {breadth.map(([tf, b]) => (
                <tr key={tf} className="align-top">
                  <td>{tf}</td><td className="num">{b.charts}</td><td className="num">{b.bullPct}%</td><td className="num">{b.bearPct}%</td><td className="num">{b.aboveEmaPct === null ? "–" : `${b.aboveEmaPct}%`}</td>
                  <td className="wrap text-muted">{Object.entries(b.counts).sort((x, y) => (y[1] ?? 0) - (x[1] ?? 0)).map(([k, n]) => `${words(k)} ${n}`).join(", ")}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <ul className="space-y-1 max-w-[90ch]">
        {m.suitability.map((x) => (
          <li key={x.tf}>
            <strong>{x.tf}:</strong>{" "}
            {!x.tested ? "Whether the rules suit this market has not been researched yet." : !x.running || !x.running.trades ? "The rules made no trade in this kind of market in the tested history." : `In this kind of market the rules made ${r3(x.running.expectancy)} per trade over ${x.running.trades} tested trades${x.running.trades < 30 ? ", too few to say anything" : ""}.`}
          </li>
        ))}
      </ul>
    </section>
  );
}

function Signals({ s }: { s: Data["signals"] }) {
  const x = s.exposure;
  return (
    <section id="signals" className="space-y-3">
      <h2>Open signals</h2>
      <p className="text-muted max-w-[90ch]">{s.note}</p>
      {x.positions > 1 && (
        <p className={x.level === "HIGH" ? "bear" : x.level === "ELEVATED" ? "pending" : "text-muted"}>
          {x.note}. {x.strongest && `${x.strongest.a} and ${x.strongest.b} move together most (${x.strongest.correlation.toFixed(2)}).`}
        </p>
      )}
      {s.rows.length === 0 && <p>No signal is open. That is normal: the rules wait for every condition.</p>}
      {s.rows.map((r) => (
        <article key={r.signalId} className="panel p-4 space-y-3">
          <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
            <h3 className="text-lead font-semibold">{r.rank ? `${r.rank}. ` : ""}{r.symbol.replace("USDT", "")}</h3>
            <Side d={r.direction} />
            {r.validity && <Validity v={r.validity} />}
            <span className="text-muted">{r.tf}, rating {r.rating}, score {r.score}, {r.netRr === null ? "reward not known" : `${r.netRr.toFixed(2)}R after costs`}, {r.version}, {words(r.regime).toLowerCase()} market</span>
            {r.expiresAt && <span className="text-muted">Entry closes {utc(r.expiresAt)} UTC</span>}
          </div>
          {r.quality ? (
            <>
              <dl className="grid sm:grid-cols-2 xl:grid-cols-5 gap-x-6 gap-y-3">
                {r.quality.parts.map((p) => (
                  <div key={p.key}>
                    <dt className="flex items-center gap-2">{p.label} <span className={`badge badge-${LEVEL[p.level]}`}>{words(p.level)}</span></dt>
                    <dd className="text-muted text-note">{p.facts.map((f) => <p key={f}>{f}</p>)}</dd>
                  </div>
                ))}
              </dl>
              <p className="text-note text-muted">{r.quality.reason} For: {r.supports.map(words).join(", ") || "none"}. Against: {r.against.map(words).join(", ") || "none"}.</p>
            </>
          ) : <p className="text-muted">Its evidence was not recorded.</p>}
        </article>
      ))}
    </section>
  );
}

const STATUS: Record<string, [string, string]> = { ERROR: ["bear", "Failed"], WORKING: ["bull", "Working"], READY: ["neutral", "Ready"], NOT_RUN: ["neutral", "Not run yet"] };
function Agents({ a, at }: { a: Data["agents"]; at: number }) {
  return (
    <section id="agents" className="space-y-3">
      <h2>Agents</h2>
      <p className="text-muted max-w-[90ch]">
        Nine roles share one server and wake on events. {a.load.overloaded ? <span className="pending">The server is busy, so research waits.</span> : `The server answers ${a.load.lagMs} ms late on average and uses ${a.load.memoryMb} MB.`}{" "}
        <Link className="link" href="/agents">Their judgements of each setup</Link>
      </p>
      <div className="panel overflow-x-auto" tabIndex={0}>
        <table className="grid-table stack-table">
          <thead><tr><th>Role</th><th>Status</th><th>Last run</th><th>Latest finding</th></tr></thead>
          <tbody>
            {a.crew.map((c) => (
              <tr key={c.id} className="align-top">
                <td className="wrap"><span className="font-semibold">{c.name}</span><span className="block text-muted text-note max-w-[52ch]">{c.mission}</span></td>
                <td className="wrap"><span className={`badge badge-${STATUS[c.status][0]}`}>{STATUS[c.status][1]}</span>{(c.task ?? c.error) && <span className="block text-note text-muted">{c.task ?? c.error}</span>}</td>
                <td>{c.lastAt ? `${ago(at - Date.parse(c.lastAt))} ago` : "–"}{c.averageMs !== null && <span className="block text-note text-muted">{c.averageMs} ms each</span>}</td>
                <td className="wrap">{c.last ? <>{words(c.last.type)}{c.last.subject ? `: ${c.last.subject}` : ""}<span className="block text-note text-muted">{utc(c.last.at)} UTC</span></> : <span className="text-muted">None recorded</span>}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <details>
        <summary className="cursor-pointer text-[var(--accent)]">Last {a.events.length} events</summary>
        <ul className="mt-2 space-y-1">{a.events.map((e) => <li key={e.id}><span className="text-muted">{utc(e.at)}</span> {words(e.type)}{e.subject ? `: ${e.subject}` : ""}</li>)}</ul>
      </details>
    </section>
  );
}

const VERDICT: Record<string, string> = { CANDIDATE: "bull", REJECTED: "bear", INSUFFICIENT: "pending", WATCHING: "neutral" };
const KIND: Record<string, string> = { ABLATION: "Which indicators earn their place", OPTIMIZE: "Better parameter values", SHADOW: "Shadow test on new candles" };
function Lab({ lab, act }: { lab: Data["lab"]; act: Act }) {
  const [busy, setBusy] = useState(false);
  const [tf, setTf] = useState(lab.timeframes[0] as string);
  const locked = busy || lab.canOperate !== null;
  const go = async (body: Record<string, unknown>, done: string) => { setBusy(true); await act(body, done); setBusy(false); };
  return (
    <section id="lab" className="space-y-3">
      <h2>Strategy lab of the strict signals</h2>
      <p className="max-w-[90ch]">
        Version {lab.active?.id ?? "–"} is running{lab.active?.since ? ` since ${utc(lab.active.since)} UTC` : ""}. Research can propose another one; only you can switch it.{" "}
        <Link className="link" href="/learning">Approve or roll back</Link>
      </p>
      {lab.rollback && <p className="bear">Going back to {lab.rollback.parent} is advised: {lab.rollback.reasons.join("; ")}.</p>}
      {lab.canOperate && <p className="pending">{lab.canOperate}</p>}
      <div className="panel p-4 space-y-3">
        <div className="flex flex-wrap items-center gap-3">
          <button className="btn" disabled={locked} onClick={() => void go({ action: lab.enabled ? "disable" : "enable" }, lab.enabled ? "Research is off." : "Research is on. It works in the pauses between scans.")}>{lab.enabled ? "Turn research off" : "Turn research on"}</button>
          <label className="flex items-center gap-2">Timeframe
            <select value={tf} onChange={(e) => setTf(e.target.value)}>{lab.timeframes.map((t) => <option key={t}>{t}</option>)}</select>
          </label>
          <button className="btn" disabled={locked} onClick={() => void go({ action: "start", kind: "ABLATION", tf }, "Queued.")}>Test the indicators</button>
          <button className="btn" disabled={locked} onClick={() => void go({ action: "start", kind: "OPTIMIZE", tf }, "Queued.")}>Search parameters</button>
        </div>
        <p className="text-muted">{lab.hold ?? "Research may run now"}. {lab.clock.unitsToday} of {lab.budget} pieces of work used today.</p>
      </div>
      {lab.proposals.length > 0 && <ul className="space-y-1">{lab.proposals.map((p) => <li key={p.versionId}><strong>{p.versionId}</strong> {words(p.stage)}: {p.hypothesis}</li>)}</ul>}
      {lab.experiments.length === 0 && <p className="text-muted">No experiment has been run on this server yet.</p>}
      {lab.experiments.map((e) => (
        <article key={e.id} className="panel p-4 space-y-2">
          <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
            <h3 className="font-semibold">{e.id}. {KIND[e.kind]}, {e.tf}</h3>
            {e.verdict && <span className={`badge badge-${VERDICT[e.verdict]}`}>{words(e.verdict)}</span>}
            <span className="text-muted">{words(e.status)}{["QUEUED", "RUNNING"].includes(e.status) ? `, ${words(e.phase).toLowerCase()} ${e.unitsDone} of ${e.unitsTotal} pairs` : ""}. {e.pairs} pairs, {utc(e.fromMs).slice(0, 10)} to {utc(e.toMs).slice(0, 10)}, {e.strategyVersion}</span>
          </div>
          <p>{e.reason ?? e.hypothesis}</p>
          {e.finalPart && <p className="text-muted">Last fifth of the history: {e.finalPart}</p>}
          {e.error && <p className="pending">{e.error}</p>}
          {e.regimes.length > 0 && <p>Worth a shadow test in one market only: {e.regimes.map((x) => `${words(x.regime)}, ${x.key}`).join("; ")}</p>}
          {e.best.length > 0 && (
            <details>
              <summary className="cursor-pointer text-[var(--accent)]">Compared with the running rules</summary>
              <div className="overflow-x-auto mt-2" tabIndex={0}>
                <table className="grid-table">
                  <thead><tr><th>Variant</th><th className="num">Trades</th><th className="num">Training</th><th className="num">Validation</th><th /></tr></thead>
                  <tbody>
                    {e.running && <tr><td>Running rules</td><td className="num">{e.running.trades}</td><td className="num" colSpan={2}>{r3(e.running.expectancy)} together</td><td /></tr>}
                    {e.best.map((b) => (
                      <tr key={b.key}>
                        <td>{b.key}</td><td className="num">{b.trades}</td><td className={`num ${tone(b.train)}`}>{r3(b.train)}</td><td className={`num ${tone(b.validation)}`}>{r3(b.validation)}</td>
                        <td>{e.status === "DONE" && <button className="btn" disabled={locked} onClick={() => void go({ action: "shadow", id: e.id, key: b.key }, "The shadow test is queued. It counts only candles from now on.")}>Shadow test</button>}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </details>
          )}
          <div className="flex flex-wrap gap-2">
            {(({ QUEUED: ["pause", "cancel"], RUNNING: ["pause", "cancel"], PAUSED: ["resume", "cancel"], FAILED: ["retry"] }) as Record<string, string[]>)[e.status]?.map((m) => (
              <button key={m} className="btn" disabled={locked} onClick={() => void go({ action: m, id: e.id }, `Experiment ${e.id}: ${m} done.`)}>{words(m)}</button>
            ))}
          </div>
        </article>
      ))}
    </section>
  );
}

const GROUP: Array<[keyof Data["performance"]["groups"], string]> = [["timeframe", "Timeframe"], ["regime", "Market"], ["indicators", "Indicators that agreed"], ["rating", "Rating"], ["score", "Score"], ["side", "Side"], ["volatility", "Volatility"], ["version", "Version"], ["pair", "Pair"]];
function Results({ p }: { p: Data["performance"] }) {
  const [by, setBy] = useState<(typeof GROUP)[number][0]>("timeframe");
  const t = p.total;
  const c = p.calibration;
  return (
    <section id="results" className="space-y-3">
      <h2>Results on paper</h2>
      {t.trades < 30 && <p className="pending">{t.trades} closed trade{t.trades === 1 ? "" : "s"}. Under 30, results are mostly luck.</p>}
      <dl className="panel p-4 grid grid-cols-2 md:grid-cols-4 gap-x-8 gap-y-4">
        <Figure k="Average after costs" v={t.trades ? signed(t.expectancy, 2, "R") : "–"} cls={tone(t.trades ? t.expectancy : null)} note={t.trades ? `${signed(t.gross, 2, "R")} before costs` : undefined} />
        <Figure k="Win rate" v={pct(t.winRate)} note={`${t.trades} trades`} />
        <Figure k="Profit factor" v={t.profitFactor?.toFixed(2) ?? "–"} note="above 1 makes money" />
        <Figure k="Deepest fall" v={t.trades ? `${t.maxDrawdown.toFixed(1)}R` : "–"} note={`${t.losingStreak} losses in a row at worst`} />
      </dl>
      {t.trades > 0 && (
        <div className="panel overflow-x-auto" tabIndex={0}>
          <div className="p-4"><label className="flex items-center gap-2">Grouped by <select value={by} onChange={(e) => setBy(e.target.value as typeof by)}>{GROUP.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></label></div>
          <table className="grid-table">
            <thead><tr><th>Group</th><th className="num">Trades</th><th className="num">Win rate</th><th className="num">Average</th></tr></thead>
            <tbody>{p.groups[by].map((g) => <tr key={g.name}><td>{by === "regime" || by === "side" ? words(g.name) : g.name}</td><td className="num">{g.trades}</td><td className="num">{pct(g.winRate)}</td><td className={`num ${tone(g.expectancy)}`}>{signed(g.expectancy, 2, "R")}</td></tr>)}</tbody>
          </table>
        </div>
      )}
      <p className="max-w-[90ch]">{c.note}{c.brier !== null && ` Brier score ${c.brier.toFixed(3)} against ${c.baseBrier?.toFixed(3)} for the overall win rate, calibration error ${((c.error ?? 0) * 100).toFixed(1)} points.`}</p>
    </section>
  );
}

function System({ s, f, exchange }: { s: Data["system"]; f: Data["market"]["freshness"]; exchange: string }) {
  const p = s.process;
  const read = p.analysesComputed + p.analysesReused;
  const bad = (Object.entries(s.components) as Array<[string, { status: string; detail: string }]>).filter(([, c]) => c.status !== "OK");
  return (
    <section id="system" className="space-y-3">
      <h2>System</h2>
      <dl className="panel p-4 grid grid-cols-2 md:grid-cols-4 gap-x-8 gap-y-4">
        <Figure k="Exchange" v={words(exchange)} note={`${s.prices.stale} of ${s.prices.symbols} prices old`} />
        <Figure k="Last good scan" v={f.scanAgeSeconds === null ? "–" : `${ago(f.scanAgeSeconds * 1000)} ago`} note={`${s.coverage.finished} of ${s.coverage.expected} since waking`} />
        <Figure k="Requests" v={p.requests.toLocaleString("en-US")} note={`${p.requestFailures} failed, ${p.rateLimited} refused`} />
        <Figure k="Database" v={`${p.databaseMs} ms`} note={`${p.dbQueries.toLocaleString("en-US")} queries since waking`} />
        <Figure k="Chart readings reused" v={read ? pct(p.analysesReused / read) : "–"} note={p.analysesComputed ? `${(p.analysisMs / p.analysesComputed).toFixed(1)} ms for each new one` : undefined} />
        <Figure k="Memory" v={`${p.memoryMb} MB`} note="a free server has 512" />
      </dl>
      {bad.map(([name, c]) => <p key={name} className={c.status === "DOWN" ? "bear" : "pending"}>{words(name)}: {c.detail}</p>)}
      <Link className="link" href="/system">Full system page</Link>
    </section>
  );
}
