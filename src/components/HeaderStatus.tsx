"use client";

import { useEffect, useState } from "react";
import type { StatusResponse } from "@/lib/types";
import { whileVisible } from "@/lib/visible";
import { sourceLabel } from "@/lib/stream/status";
import { FeedBadge, utc } from "./ui";

/** The first scan after waking starts within seconds and takes less than this. */
const WAKING_MS = 120_000;

export function HeaderStatus() {
  const [status, setStatus] = useState<StatusResponse | null>(null);
  const [clock, setClock] = useState("");

  useEffect(() => {
    let alive = true;
    const load = async () => {
      try {
        const res = await fetch("/api/status", { cache: "no-store" });
        if (res.ok && alive) setStatus((await res.json()) as StatusResponse);
      } catch {
        /* keep last known state */
      }
    };
    const end = whileVisible(() => {
      void load();
      const t = setInterval(load, 30_000);
      return () => clearInterval(t);
    });
    // A free server falls asleep fifteen minutes after its last request. A page left open in the background still wants its scans.
    const t = setInterval(() => document.hidden && void fetch("/api/health?brief=1", { cache: "no-store" }).catch(() => undefined), 10 * 60_000);
    const c = setInterval(() => setClock(new Date().toISOString().slice(11, 19) + " UTC"), 1000);
    return () => {
      alive = false;
      end();
      clearInterval(t);
      clearInterval(c);
    };
  }, []);

  const scanning = status && (status.scan.running || status.scheduler.uptimeMs < WAKING_MS);
  return (
    <>
      {status?.scanStale.stale && scanning && (
        <span role="status" className="pending">
          Scanning
        </span>
      )}
      {status?.scanStale.stale && !scanning && status.scanStale.lastFinishedAt && (
        <span role="status" className="badge badge-bear" title="Setups are not being checked, so an empty list does not mean there are none.">
          <span className="wide">Last scan {utc(status.scanStale.lastFinishedAt)} UTC</span>
          <span className="narrow">Scan is late</span>
        </span>
      )}
      {status && (
        <span className="flex items-center gap-2" title={status.priceHub.trouble?.detail || status.provider.label}>
          <span className={`wide ${status.provider.failover ? "pending" : ""}`}>{sourceLabel(status.provider.active, status.provider.failover)}</span>
          <FeedBadge state={status.priceHub.state} />
        </span>
      )}
      <span className="text-muted wide" style={{ fontVariantNumeric: "tabular-nums" }}>{clock}</span>
    </>
  );
}
