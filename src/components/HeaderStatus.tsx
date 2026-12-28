"use client";

import { useEffect, useState } from "react";
import type { StatusResponse } from "@/lib/types";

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
    void load();
    const t = setInterval(load, 20_000);
    const c = setInterval(() => setClock(new Date().toISOString().slice(11, 19) + " UTC"), 1000);
    return () => {
      alive = false;
      clearInterval(t);
      clearInterval(c);
    };
  }, []);

  return (
    <>
      <span
        className={
          status?.provider.failover
            ? "pending"
            : status?.provider.active
              ? "bull"
              : "text-muted"
        }
        title={
          status?.provider.primaryError
            ? `Primary ${status.provider.primary}: ${status.provider.primaryError} — failover active`
            : `Market data: ${status?.provider.label ?? "initialising"}`
        }
      >
        ● {status?.provider.active ?? "…"}
        {status?.provider.failover ? " (FAILOVER)" : ""}
      </span>
      <span className="text-muted">{clock}</span>
    </>
  );
}
