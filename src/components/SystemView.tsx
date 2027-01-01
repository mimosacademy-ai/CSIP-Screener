"use client";

import type { ReactNode } from "react";
import type { systemHealth } from "@/lib/queries";
import { type Json, useApi } from "@/lib/useApi";
import { ago, Figure, utc, words } from "./ui";

type System = Json<Awaited<ReturnType<typeof systemHealth>>>;
const seconds = (ms: number | null) => (ms === null ? "–" : ms < 1000 ? `${ms} ms` : `${(ms / 1000).toFixed(1)} s`);
const count = (n: number) => n.toLocaleString("en-US");

/** One scan more or less says nothing in the first minutes. */
const low = (c: System["coverage"]) => c.expected >= 3 && c.pct < 90 && c.expected - c.finished > 1;

function headline(s: System): string {
  if (s.freshness.stale) return "Market data is out of date";
  if (low(s.coverage)) return `${s.coverage.finished} of ${s.coverage.expected} scans finished since the server woke`;
  return "Everything is running";
}

export function SystemView({ alerts }: { alerts?: ReactNode }) {
  const { data, error } = useApi<System>("/api/system", 15_000);
  if (!data) return <div className="page text-muted">{error ?? "Loading…"}</div>;
  const { coverage: c, process: p, prices, exchange, freshness: f } = data;
  const reused = p.analysesReused + p.analysesComputed;
  return (
    <div className="page space-y-8">
      <div>
        <h1>{headline(data)}</h1>
        {error && <p role="status" className="pending">These readings are old. {error}</p>}
        {low(c) && (
          <p className="pending max-w-[90ch]">
            Scans failed or stopped while the server was awake, so setups may have been missed. The history below shows what went wrong.
          </p>
        )}
      </div>
      <section className="panel p-4 space-y-4">
        <h2>Scanning</h2>
        <dl className="grid grid-cols-2 md:grid-cols-4 gap-x-8 gap-y-4">
          <Figure k="Scans since waking" v={`${c.pct}%`} note={`${c.finished} of ${c.expected} scans${c.failedScans ? `, ${c.failedScans} failed` : ""}`} />
          <Figure k="Last good scan" v={f.scanAgeSeconds === null ? "–" : `${ago(f.scanAgeSeconds * 1000)} ago`} note={`${utc(f.lastScanAt)} UTC`} />
          <Figure k="Time per scan" v={seconds(c.medianScanMs)} note={`last ${seconds(c.lastScanMs)}, slowest ${seconds(c.slowestScanMs)}`} />
          <Figure k="Candle close to signal" v={seconds(p.signalLatencyMs)} note={p.signalLatencyMs === null ? "no signal since the server started" : "for the newest signal"} />
        </dl>
      </section>
      <section className="panel p-4 space-y-4">
        <h2>Market data</h2>
        <dl className="grid grid-cols-2 md:grid-cols-4 gap-x-8 gap-y-4">
          <Figure k="Exchange in use" v={words(exchange.active)} note={exchange.failover ? "replacing the first choice" : "the first choice"} />
          <Figure k="Newest price" v={f.priceAgeSeconds === null ? "–" : `${ago(f.priceAgeSeconds * 1000)} old`} note={prices.transport === "WEBSOCKET" ? "over a live socket" : prices.transport === "REST_POLL" ? "read every 5 seconds" : "no price feed"} />
          <Figure k="Old prices" v={`${prices.staleSymbols} of ${prices.symbols}`} note={`${prices.reconnects} reconnections`} />
          <Figure k="Failed requests" v={`${count(p.requestFailures)} of ${count(p.requests)}`} note={`${p.rateLimited} refused for too many requests`} />
        </dl>
        {exchange.failover && (
          <p className="text-muted max-w-[90ch]">
            Candles, prices and signals all come from {words(exchange.active)} while it is in use; two exchanges are never mixed in one calculation. Its volumes and prices differ slightly from the first choice, so a signal can differ too.
          </p>
        )}
        <ul className="space-y-1">
          {exchange.reports.map((r) => (
            <li key={r.id} className="grid grid-cols-[96px_minmax(0,1fr)] gap-x-3">
              <span>{words(r.id)}</span>
              <span className="text-muted break-words">
                {words(r.status)}. {r.detail}
              </span>
            </li>
          ))}
        </ul>
      </section>
      <section className="panel p-4 space-y-4">
        <h2>Server</h2>
        <dl className="grid grid-cols-2 md:grid-cols-4 gap-x-8 gap-y-4">
          <Figure k="Running since" v={utc(p.upSince)} note="UTC" />
          <Figure k="Memory" v={`${p.memoryMb} MB`} note="a free server has 512" />
          <Figure k="Database answer" v={`${p.databaseMs} ms`} note={p.databaseHost === "other" ? undefined : `${words(p.databaseHost.toUpperCase())} database`} />
          <Figure k="Chart readings reused" v={reused ? `${Math.round((p.analysesReused / reused) * 100)}%` : "–"} note="no new candle, so not computed again" />
        </dl>
      </section>
      <section className="panel p-4 space-y-4">
        <h2>AI use and cost</h2>
        <dl className="grid grid-cols-2 md:grid-cols-4 gap-x-8 gap-y-4">
          <Figure k="Calls to Claude" v={count(data.ai.calls)} note={`in 30 days, ${data.ai.failed} failed`} />
          <Figure k="Tokens" v={count(data.ai.tokensIn + data.ai.tokensOut)} note={`${count(data.ai.tokensIn)} read, ${count(data.ai.tokensOut)} written`} />
          <Figure k="Estimated cost" v={`$${data.ai.costUsd.toFixed(2)}`} note="in 30 days" />
          <Figure k="Today" v={`$${data.ai.todayUsd.toFixed(2)}`} note={`at most $${data.ai.budgetUsd} a day`} />
        </dl>
        <p className="text-muted max-w-[90ch]">
          {!data.ai.enabled ? "Claude is switched off in Settings. " : !data.ai.configured ? "The server has no key for Claude, so it cannot cost anything. " : ""}Scanning, signals, scheduled tasks and research work by fixed rules and use no AI.
        </p>
      </section>
      {alerts}
      <section>
        <h2 className="mb-2">Changes of state</h2>
        {data.events.length === 0 && <p className="text-muted">None recorded yet.</p>}
        <ul className="space-y-1">
          {data.events.map((e) => (
            <li key={e.id} className="grid grid-cols-[136px_minmax(0,1fr)] md:grid-cols-[136px_112px_minmax(0,1fr)] gap-x-3">
              <span className="text-muted">{utc(e.at)}</span>
              <span className={e.status === "OK" ? "" : "pending"}>
                {words(e.component)}
              </span>
              <span className="text-muted break-words min-w-0 col-span-2 md:col-span-1">{e.detail}</span>
            </li>
          ))}
        </ul>
      </section>
    </div>
  );
}
