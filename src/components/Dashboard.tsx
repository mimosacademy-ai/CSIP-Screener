"use client";

/**
 * Dashboard — lightweight trading terminal.
 *
 * Performance rules applied:
 *  - ONE EventSource for all live prices (no per-row connections).
 *  - Prices update through useSyncExternalStore so only changed rows re-render.
 *  - Table rows are memoised; sorting/filtering is memoised.
 *  - Search is debounced.
 *  - The 150-row grid is windowed (renders a slice with a scroll pager).
 *  - The signal chart is lazy-loaded ONLY when a signal is selected.
 */
import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import dynamic from "next/dynamic";

const SignalDetailComponent = dynamic(() => import("./SignalDetail").then((m) => ({ default: m.SignalDetail })), {
  ssr: false,
  loading: () => <div className="p-4 text-muted">Loading signal analysis…</div>,
});
import { useLivePrice, useStreamMeta, startPriceStream, stopPriceStream } from "@/lib/stream/priceStore";
import type { MatrixResponse, MatrixRow, ScheduleResponse } from "@/lib/types";

const STATUS_LABEL: Record<string, { text: string; cls: string }> = {
  SETUP_DETECTED: { text: "SETUP DETECTED", cls: "badge-bull" },
  WAITING_FOR_TRIGGER: { text: "WAITING FOR TRIGGER", cls: "badge-pending" },
  ENTRY_TRIGGERED: { text: "ENTRY TRIGGERED", cls: "badge-bull" },
  ACTIVE_SIGNAL: { text: "ACTIVE", cls: "badge-bull" },
  TP1_HIT: { text: "TP1 HIT", cls: "badge-bull" },
  TP2_HIT: { text: "TP2 HIT", cls: "badge-bull" },
  TP3_HIT: { text: "TP3 HIT", cls: "badge-bull" },
  STOP_LOSS_HIT: { text: "STOP LOSS HIT", cls: "badge-bear" },
  EXPIRED: { text: "EXPIRED", cls: "badge-neutral" },
  INVALIDATED: { text: "INVALIDATED", cls: "badge-bear" },
};

function decimalsFor(price: number | null | undefined) {
  if (!price || !Number.isFinite(price)) return 4;
  const s = String(price);
  if (Math.abs(price) >= 1000) return 2;
  if (s.includes(".")) return Math.min(8, Math.max(2, s.split(".")[1].length));
  return 4;
}

const fmt = (v: number | null | undefined, d = 4) =>
  v === null || v === undefined || !Number.isFinite(v) ? "—" : Math.abs(v) >= 1000 ? v.toLocaleString(undefined, { maximumFractionDigits: 2 }) : v.toFixed(d);

const compact = (v: number | null | undefined) => {
  if (v === null || v === undefined || !Number.isFinite(v)) return "—";
  if (Math.abs(v) >= 1e9) return `${(v / 1e9).toFixed(2)}B`;
  if (Math.abs(v) >= 1e6) return `${(v / 1e6).toFixed(1)}M`;
  if (Math.abs(v) >= 1e3) return `${(v / 1e3).toFixed(1)}K`;
  return v.toFixed(0);
};

const hhmmss = (sec: number) => {
  const s = Math.max(0, Math.floor(sec));
  const m = Math.floor(s / 60);
  return `${String(m).padStart(2, "0")}:${String(s % 60).padStart(2, "0")}`;
};

/* ------------------------------------------------------------------ */

const PriceCell = memo(function PriceCell({ symbol, fallback }: { symbol: string; fallback: number | null }) {
  const lp = useLivePrice(symbol);
  if (!lp) return <span className="text-muted">{fmt(fallback)}</span>;
  const cls = lp.direction === "UP" ? "bull" : lp.direction === "DOWN" ? "bear" : "";
  return (
    <span className={`price-cell ${cls}`} title={`${lp.provider} · updated ${new Date(lp.updatedAt).toISOString().slice(11, 19)} UTC${lp.stale ? " · STALE" : ""}`}>
      {fmt(lp.price, decimalsFor(lp.price))}
      {lp.stale && <span className="badge badge-pending ml-1">STALE</span>}
    </span>
  );
});

const Countdown = memo(function Countdown() {
  const [skew, setSkew] = useState(0);
  const [now, setNow] = useState(Date.now());
  const [sched, setSched] = useState<ScheduleResponse | null>(null);

  useEffect(() => {
    let alive = true;
    const load = async () => {
      try {
        const res = await fetch("/api/schedule", { cache: "no-store" });
        if (!res.ok) return;
        const j = (await res.json()) as ScheduleResponse;
        if (alive) {
          setSched(j);
          setSkew(Date.now() - j.serverTime);
        }
      } catch {
        /* keep last */
      }
    };
    void load();
    const t = setInterval(load, 15_000);
    const c = setInterval(() => setNow(Date.now()), 1000);
    return () => {
      alive = false;
      clearInterval(t);
      clearInterval(c);
    };
  }, []);

  const serverNow = now - skew;
  if (!sched) return <span className="text-muted">—</span>;

  if (sched.scanning) {
    return (
      <span className="pending">
        SCANNING {sched.pairsScanned ?? 0} / {sched.pairsSelected ?? 0} PAIRS
      </span>
    );
  }
  if (sched.lastScanStatus === "FAILED") {
    return <span className="bear">SCAN FAILED · {sched.lastScanError?.slice(0, 40) ?? ""}</span>;
  }
  if (sched.lastScanStatus === "PARTIAL") {
    return <span className="pending">PARTIAL SCAN · {sched.pairsFailed ?? 0} failed · next {sched.nextScanAt ? hhmmss((sched.nextScanAt - serverNow) / 1000) : "—"}</span>;
  }
  if (sched.nextScanAt === null) return <span className="pending">SCAN IN PROGRESS</span>;
  const remaining = (sched.nextScanAt - serverNow) / 1000;
  if (remaining <= 0) return <span className="pending">STARTING…</span>;
  return (
    <span title={`next scan ${new Date(sched.nextScanAt).toISOString()} · interval ${sched.scanIntervalSeconds}s`}>
      {hhmmss(remaining)}
    </span>
  );
});

/* ------------------------------------------------------------------ */

const Row = memo(function Row({
  r,
  onSelect,
}: {
  r: MatrixRow & { livePrice: MatrixResponse["rows"][number]["livePrice"] };
  onSelect: (row: MatrixRow & { livePrice: MatrixResponse["rows"][number]["livePrice"] }) => void;
}) {
  const isWait = r.action === "WAIT";
  const dirCls = isWait ? "text-muted" : r.action === "LONG" ? "bull" : "bear";
  const st = r.status ? STATUS_LABEL[r.status] : null;
  return (
    <tr onClick={() => onSelect(r)} className="cursor-pointer">
      <td className="text-muted">{r.rank}</td>
      <td className="font-medium">{r.symbol}</td>
      <td style={{ textAlign: "right" }}>
        <PriceCell symbol={r.symbol} fallback={r.price} />
      </td>
      <td style={{ textAlign: "right" }} className={(r.change24h ?? 0) >= 0 ? "bull" : "bear"}>
        {r.change24h === null ? "—" : `${r.change24h >= 0 ? "+" : ""}${r.change24h.toFixed(2)}%`}
      </td>
      <td style={{ textAlign: "right" }} className="text-muted">
        {compact(r.turnover24h)}
      </td>
      <td style={{ textAlign: "center" }}>{trend(r.dailyTrend, r.dailyScore)}</td>
      <td style={{ textAlign: "center" }}>{trend(r.h4Trend, r.h4Score)}</td>
      <td style={{ textAlign: "center" }}>
        <span className={`badge ${isWait ? "badge-neutral" : r.action === "LONG" ? "badge-bull" : "badge-bear"}`}>{isWait ? "WAIT" : r.action}</span>
      </td>
      <td style={{ textAlign: "center" }} className={r.entryTf ? "" : "text-muted"}>
        {r.entryTf ? r.entryTf.toUpperCase() : "—"}
      </td>
      <td style={{ textAlign: "right" }} className={dirCls}>
        {isWait ? "—" : fmt(r.triggerPrice)}
        {!isWait && <span className="text-muted"> {r.triggerType === "PULLBACK" ? "⤓" : "⤒"}</span>}
      </td>
      <td style={{ textAlign: "right" }} className="bull">
        {isWait ? "—" : fmt(r.tp1)}
      </td>
      <td style={{ textAlign: "right" }} className="bull">
        {isWait ? "—" : fmt(r.tp2)}
      </td>
      <td style={{ textAlign: "right" }} className="bull">
        {isWait ? "—" : fmt(r.tp3)}
      </td>
      <td style={{ textAlign: "right" }} className="bear">
        {isWait ? "—" : fmt(r.stopLoss)}
      </td>
      <td style={{ textAlign: "right" }} className="text-muted">
        {r.rrTp1 === null ? "—" : `${r.rrTp1.toFixed(2)}R`}
      </td>
      <td style={{ textAlign: "center" }}>
        {!isWait && r.score !== null ? (
          <span className={r.rating === "A+" || r.rating === "A" ? "bull" : r.rating === "C" ? "pending" : r.rating === "D" ? "text-muted" : ""}>
            {r.score} · {r.rating}
          </span>
        ) : (
          <span className="text-muted">—</span>
        )}
      </td>
      <td style={{ textAlign: "right" }} className="text-muted">
        {r.winRate === null ? <span className="pending">PENDING</span> : `${(r.winRate * 100).toFixed(1)}%`}
      </td>
      <td style={{ textAlign: "right" }} className="text-muted">
        {r.sample ?? "—"}
      </td>
      <td style={{ textAlign: "left" }}>{st ? <span className={`badge ${st.cls}`}>{st.text}</span> : <span className="text-muted">—</span>}</td>
    </tr>
  );
});

function trend(direction: string | null, score: number | null) {
  if (!direction) return <span className="text-muted">—</span>;
  const cls = direction === "BULLISH" ? "bull" : direction === "BEARISH" ? "bear" : "text-muted";
  return (
    <span className={cls}>
      {direction === "BULLISH" ? "▲" : direction === "BEARISH" ? "▼" : "•"} {score ?? ""}
    </span>
  );
}

/* ------------------------------------------------------------------ */

export function Dashboard() {
  const [data, setData] = useState<MatrixResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [selected, setSelected] = useState<string | null>(null);
  const [sortKey, setSortKey] = useState<"rank" | "score" | "rrTp1" | "winRate" | "change24h" | "turnover24h">("score");
  const [sortAsc, setSortAsc] = useState(false);
  const [search, setSearch] = useState("");
  const [debouncedSearch, setDebouncedSearch] = useState("");
  const [filters, setFilters] = useState({ direction: "ALL", rating: "ALL", minScore: 0, minRR: 0, minWinRate: 0, minSample: 0, tf: "ALL" });
  const [pageSize, setPageSize] = useState(60);
  const [diag, setDiag] = useState<Record<string, unknown> | null>(null);
  const [showDiag, setShowDiag] = useState(false);
  const [scanBusy, setScanBusy] = useState(false);
  const [scanMsg, setScanMsg] = useState<string | null>(null);
  const meta = useStreamMeta();
  const sentinel = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    startPriceStream();
    return () => stopPriceStream();
  }, []);

  useEffect(() => {
    const t = setTimeout(() => setDebouncedSearch(search), 250);
    return () => clearTimeout(t);
  }, [search]);

  const load = useCallback(async () => {
    try {
      const res = await fetch("/api/matrix", { cache: "no-store" });
      if (!res.ok) throw new Error(res.statusText);
      setData((await res.json()) as MatrixResponse);
      setError(null);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
    const t = setInterval(() => void load(), 20_000);
    return () => clearInterval(t);
  }, [load]);

  const loadDiag = useCallback(async () => {
    try {
      const res = await fetch("/api/stream/diagnostics", { cache: "no-store" });
      if (res.ok) setDiag((await res.json()) as Record<string, unknown>);
    } catch {
      /* optional */
    }
  }, []);

  useEffect(() => {
    if (showDiag) void loadDiag();
  }, [showDiag, loadDiag]);

  const filtered = useMemo(() => {
    const rows = data?.rows ?? [];
    let out = rows;
    if (filters.direction !== "ALL") {
      out = out.filter((r) => r.action === filters.direction);
      if (filters.direction !== "WAIT") out = out.filter((r) => r.action !== "WAIT");
    }
    if (filters.rating !== "ALL") out = out.filter((r) => r.rating === filters.rating);
    if (filters.minScore > 0) out = out.filter((r) => (r.score ?? 0) >= filters.minScore);
    if (filters.minRR > 0) out = out.filter((r) => (r.rrTp1 ?? 0) >= filters.minRR);
    if (filters.minWinRate > 0) out = out.filter((r) => (r.winRate ?? 0) * 100 >= filters.minWinRate);
    if (filters.minSample > 0) out = out.filter((r) => (r.sample ?? 0) >= filters.minSample);
    if (filters.tf !== "ALL") out = out.filter((r) => r.entryTf === filters.tf);
    if (debouncedSearch) out = out.filter((r) => r.symbol.includes(debouncedSearch.toUpperCase()));
    const dir = sortAsc ? 1 : -1;
    const key = sortKey;
    return [...out].sort((a, b) => {
      const pick = (r: MatrixRow) =>
        key === "score" ? (r.score ?? -1) : key === "rrTp1" ? (r.rrTp1 ?? -1) : key === "winRate" ? (r.winRate ?? -1) : key === "change24h" ? (r.change24h ?? -999) : key === "turnover24h" ? r.turnover24h : (r.rank ?? 9999);
      const av = pick(a);
      const bv = pick(b);
      if (av === bv) return a.rank - b.rank;
      return (Number(av) - Number(bv)) * dir;
    });
  }, [data, filters, sortKey, sortAsc, debouncedSearch]);

  const visible = useMemo(() => filtered.slice(0, pageSize), [filtered, pageSize]);

  useEffect(() => {
    const el = sentinel.current;
    if (!el) return;
    const io = new IntersectionObserver((entries) => {
      if (entries[0]?.isIntersecting) setPageSize((p) => Math.min(filtered.length, p + 40));
    });
    io.observe(el);
    return () => io.disconnect();
  }, [filtered.length]);

  const stats = useMemo(() => {
    const rows = data?.rows ?? [];
    const active = rows.filter((r) => r.action !== "WAIT");
    return {
      monitored: rows.length,
      long: active.filter((r) => r.action === "LONG").length,
      short: active.filter((r) => r.action === "SHORT").length,
      highRated: active.filter((r) => (r.score ?? 0) >= 80).length,
      wait: rows.length - active.length,
    };
  }, [data]);

  const scanNow = useCallback(async () => {
    setScanBusy(true);
    setScanMsg(null);
    try {
      const res = await fetch("/api/schedule?refresh=0", { method: "POST" });
      const j = (await res.json()) as { accepted?: boolean; reason?: string; runId?: number };
      setScanMsg(res.ok ? `Scan started (run ${j.runId}).` : `Scan not started: ${j.reason ?? res.statusText}`);
      await load();
    } catch (err) {
      setScanMsg(`Could not start scan: ${(err as Error).message}`);
    } finally {
      setScanBusy(false);
    }
  }, [load]);

  const onSelect = useCallback((row: MatrixRow & { livePrice: MatrixResponse["rows"][number]["livePrice"] }) => {
    setSelected((prev) => (prev === row.symbol ? null : row.symbol));
  }, []);

  const clearSelection = useCallback(() => setSelected(null), []);

  const head = (key: typeof sortKey, label: string, align: "left" | "right" | "center" = "right") => (
    <th
      style={{ textAlign: align }}
      onClick={() => {
        if (sortKey === key) setSortAsc(!sortAsc);
        else {
          setSortKey(key);
          setSortAsc(false);
        }
      }}
    >
      {label}
      {sortKey === key ? (sortAsc ? " ↑" : " ↓") : ""}
    </th>
  );

  return (
    <div className="p-3 space-y-3">
      {/* header */}
      <div className="grid grid-cols-2 md:grid-cols-4 xl:grid-cols-8 gap-2">
        <Stat label="Datasource" value={`${data?.provider.active ?? "—"} ${data?.provider.status === "CONNECTED" ? "LIVE" : data?.provider.status ?? ""}`} tone={data?.provider.status === "CONNECTED" ? "bull" : data?.provider.status === "DEGRADED" ? "pending" : "bear"} sub={`${data?.provider.binanceMode ?? ""} · turnover ${data?.provider.turnoverSource?.replace("BINANCE_", "") ?? ""}`} />
        <Stat label="Secondary" value={secondaryStatus(data)} sub="standby unless primary fails" />
        <Stat label="Top pairs monitored" value={stats.monitored} sub={`universe target ${data?.settings.universeSize ?? 150}`} />
        <Stat label="Active LONG" value={stats.long} tone="bull" />
        <Stat label="Active SHORT" value={stats.short} tone="bear" />
        <Stat label="High rated (≥80)" value={stats.highRated} tone="pending" />
        <Stat label="WAIT (no setup)" value={stats.wait} sub="quality over quantity" />
        <Stat
          label="NEXT AUTO SCAN"
          value={<Countdown />}
          sub={`every ${data?.schedule.scanIntervalSeconds ?? 300}s · universe ${data?.schedule.universeRefreshSeconds ?? 1800}s`}
        />
      </div>

      <div className="panel p-3 flex flex-wrap items-center gap-x-5 gap-y-2 text-[11px]">
        <span className="text-muted">
          STREAM{" "}
          <span className={meta.connected ? "bull" : "bear"}>{meta.connected ? "LIVE" : "RECONNECTING"}</span>{" "}
          <span className="text-muted">
            {meta.provider} · {meta.symbols} symbols · {meta.staleSymbols} stale · {meta.reconnects} reconnects
          </span>
        </span>
        <span className="text-muted">
          LAST SCAN{" "}
          <span className="text-[#e6e9ef]">
            {data?.schedule.lastScanCompletedAt ? new Date(data.schedule.lastScanCompletedAt).toISOString().slice(11, 19) + " UTC" : "—"}
          </span>
          {data?.schedule.lastScanStatus && (
            <span className={data.schedule.lastScanStatus === "COMPLETE" ? "bull" : data.schedule.lastScanStatus === "PARTIAL" ? "pending" : "bear"}>
              {" "}
              {data.schedule.lastScanStatus}
            </span>
          )}
        </span>
        <span className="text-muted">
          PROGRESS{" "}
          <span className="text-[#e6e9ef]">
            {data?.schedule.pairsScanned ?? "—"}/{data?.schedule.pairsSelected ?? "—"}
          </span>
          <span className={(data?.schedule.pairsFailed ?? 0) > 0 ? "bear" : "text-muted"}>
            {" "}
            · {data?.schedule.pairsFailed ?? 0} failed · {data?.schedule.pairsPending ?? 0} pending
          </span>
        </span>
        <span className="text-muted">
          DURATION{" "}
          <span className="text-[#e6e9ef]">{data?.schedule.lastScanDurationMs ? `${(data.schedule.lastScanDurationMs / 1000).toFixed(1)}s` : "—"}</span>
        </span>
        <div className="ml-auto flex gap-2">
          <button className="btn" onClick={() => setShowDiag(!showDiag)}>
            {showDiag ? "Hide diagnostics" : "Diagnostics"}
          </button>
          <button className="btn btn-primary" onClick={scanNow} disabled={scanBusy || (data?.schedule.scanning ?? false)}>
            {scanBusy || data?.schedule.scanning ? "SCANNING…" : "SCAN NOW"}
          </button>
        </div>
      </div>

      {scanMsg && <div className="panel p-2 text-[11px] pending">{scanMsg}</div>}
      {error && <div className="panel p-2 text-[11px] bear">Data error: {error}</div>}

      {showDiag && diag && (
        <div className="panel p-3 text-[11px]">
          <div className="text-muted uppercase mb-2">Market data diagnostics</div>
          <pre className="text-[10px] whitespace-pre-wrap">{JSON.stringify(diag, null, 2)}</pre>
        </div>
      )}

      {/* selected signal detail (lazy-loaded chart) */}
      {selected && (
        <div className="panel">
          <div className="px-3 py-2 border-b border-[#1e2430] flex items-center gap-3">
            <span className="text-[11px] uppercase tracking-wider text-muted">SIGNAL DETAIL</span>
            <span className="font-medium">{selected}</span>
            <button className="btn ml-auto" onClick={clearSelection}>
              Close (disposes chart)
            </button>
          </div>
          <SignalDetailLazy signalSymbol={selected} />
        </div>
      )}

      {/* filters */}
      <div className="panel p-3 grid grid-cols-2 md:grid-cols-4 xl:grid-cols-8 gap-2 text-[11px]">
        <label className="flex flex-col gap-1">
          <span className="text-muted">Direction</span>
          <select value={filters.direction} onChange={(e) => setFilters({ ...filters, direction: e.target.value })}>
            <option value="ALL">All</option>
            <option value="LONG">LONG only</option>
            <option value="SHORT">SHORT only</option>
            <option value="WAIT">WAIT only</option>
          </select>
        </label>
        <label className="flex flex-col gap-1">
          <span className="text-muted">Rating</span>
          <select value={filters.rating} onChange={(e) => setFilters({ ...filters, rating: e.target.value })}>
            <option value="ALL">All</option>
            <option value="A+">A+ exceptional</option>
            <option value="A">A strong</option>
            <option value="B">B good</option>
            <option value="C">C moderate</option>
          </select>
        </label>
        <label className="flex flex-col gap-1">
          <span className="text-muted">Min score</span>
          <input type="number" value={filters.minScore} onChange={(e) => setFilters({ ...filters, minScore: Number(e.target.value) })} />
        </label>
        <label className="flex flex-col gap-1">
          <span className="text-muted">Min RR</span>
          <input type="number" step="0.1" value={filters.minRR} onChange={(e) => setFilters({ ...filters, minRR: Number(e.target.value) })} />
        </label>
        <label className="flex flex-col gap-1">
          <span className="text-muted">Min win rate %</span>
          <input type="number" value={filters.minWinRate} onChange={(e) => setFilters({ ...filters, minWinRate: Number(e.target.value) })} />
        </label>
        <label className="flex flex-col gap-1">
          <span className="text-muted">Min sample</span>
          <input type="number" value={filters.minSample} onChange={(e) => setFilters({ ...filters, minSample: Number(e.target.value) })} />
        </label>
        <label className="flex flex-col gap-1">
          <span className="text-muted">Entry TF</span>
          <select value={filters.tf} onChange={(e) => setFilters({ ...filters, tf: e.target.value })}>
            <option value="ALL">All</option>
            <option value="5m">5M</option>
            <option value="15m">15M</option>
            <option value="1h">1H</option>
            <option value="4h">4H</option>
          </select>
        </label>
        <label className="flex flex-col gap-1">
          <span className="text-muted">Search pair</span>
          <input placeholder="BTC" value={search} onChange={(e) => setSearch(e.target.value)} />
        </label>
      </div>

      {/* table */}
      <div className="panel overflow-auto" style={{ maxHeight: "68vh" }}>
        <table className="grid-table">
          <thead>
            <tr>
              {head("rank", "#", "left")}
              <th style={{ textAlign: "left" }}>Pair</th>
              <th style={{ textAlign: "right" }}>Live Price</th>
              {head("change24h", "24H %")}
              {head("turnover24h", "24H Turnover")}
              <th style={{ textAlign: "center" }}>1D Trend</th>
              <th style={{ textAlign: "center" }}>H4 Trend</th>
              <th style={{ textAlign: "center" }}>Signal</th>
              <th style={{ textAlign: "center" }}>Entry TF</th>
              <th style={{ textAlign: "right" }}>Trigger</th>
              <th style={{ textAlign: "right" }}>TP1</th>
              <th style={{ textAlign: "right" }}>TP2</th>
              <th style={{ textAlign: "right" }}>TP3</th>
              <th style={{ textAlign: "right" }}>Stop Loss</th>
              {head("rrTp1", "RR")}
              {head("score", "Rating")}
              {head("winRate", "Hist. Win Rate")}
              <th style={{ textAlign: "right" }}>Sample</th>
              <th style={{ textAlign: "left" }}>Status</th>
            </tr>
          </thead>
          <tbody>
            {loading && (
              <tr>
                <td colSpan={18} className="text-muted p-4">
                  Loading screening matrix…
                </td>
              </tr>
            )}
            {!loading && visible.map((r) => <Row key={r.symbol} r={r} onSelect={onSelect} />)}
            {!loading && visible.length === 0 && (
              <tr>
                <td colSpan={18} className="text-muted p-4">
                  No pairs match the current filters.
                </td>
              </tr>
            )}
          </tbody>
        </table>
        <div ref={sentinel} />
        <div className="px-3 py-2 text-[10px] text-muted">
          Showing {visible.length} of {filtered.length} filtered pairs ({(data?.rows ?? []).length} in universe) — scroll to load more. Click any pair to open its
          signal chart and the recorded indicator conditions.
        </div>
      </div>

      <p className="text-[10px] text-muted leading-relaxed px-1">
        Live prices stream from the Binance futures WebSocket; candle-based indicators are computed server-side on confirmed candles only and are cached per
        timeframe, so a price tick never triggers a full recalculation. Historical win rate shows <span className="pending">PENDING</span> until a completed
        backtest exists for that exact (pair, direction, timeframe, period) configuration. Ratings are engineering scores, not probabilities of success.
      </p>
    </div>
  );
}

function secondaryStatus(data: MatrixResponse | null) {
  const bybit = data?.provider.reports?.find((r) => r.id === "BYBIT");
  if (!bybit) return "—";
  return bybit.status === "ACTIVE_FALLBACK" ? "BYBIT ACTIVE" : `BYBIT ${bybit.status}`;
}

function Stat({ label, value, sub, tone }: { label: string; value: React.ReactNode; sub?: string; tone?: "bull" | "bear" | "pending" }) {
  const cls = tone === "bull" ? "bull" : tone === "bear" ? "bear" : tone === "pending" ? "pending" : "";
  return (
    <div className="panel p-3">
      <div className="text-[10px] uppercase tracking-wider text-muted">{label}</div>
      <div className={`text-[15px] mt-1 ${cls}`}>{value}</div>
      {sub && <div className="text-[9px] text-muted mt-0.5 leading-tight">{sub}</div>}
    </div>
  );
}

/** Lazy boundary: the heavy chart bundle only loads when a signal is selected. */
function SignalDetailLazy({ signalSymbol }: { signalSymbol: string }) {
  const [signalId, setSignalId] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [rows, setRows] = useState<Array<{ signalId: string; direction: string; entryTf: string; status: string; score: number; rating: string; detectedAt: string }>>([]);

  useEffect(() => {
    let alive = true;
    setLoading(true);
    void (async () => {
      try {
        const res = await fetch(`/api/signals?search=${encodeURIComponent(signalSymbol)}&limit=8`, { cache: "no-store" });
        if (res.ok) {
          const j = (await res.json()) as { rows: typeof rows };
          if (alive) setRows(j.rows ?? []);
          const open = (j.rows ?? []).find((r) => ["SETUP_DETECTED", "WAITING_FOR_TRIGGER", "ENTRY_TRIGGERED", "ACTIVE_SIGNAL", "TP1_HIT", "TP2_HIT"].includes(r.status));
          if (alive) setSignalId((open ?? (j.rows ?? [])[0])?.signalId ?? null);
        }
      } finally {
        if (alive) setLoading(false);
      }
    })();
    return () => {
      alive = false;
    };
  }, [signalSymbol]);

  return (
    <div>
      {rows.length > 1 && (
        <div className="px-3 py-2 flex flex-wrap gap-2 border-b border-[#1e2430]">
          {rows.map((r) => (
            <button key={r.signalId} className={signalId === r.signalId ? "btn btn-primary" : "btn"} onClick={() => setSignalId(r.signalId)}>
              {r.direction} {r.entryTf.toUpperCase()} · {r.status.replace(/_/g, " ")} · {r.score} {r.rating} · {new Date(r.detectedAt).toISOString().slice(5, 16).replace("T", " ")}
            </button>
          ))}
        </div>
      )}
      {loading ? (
        <div className="p-4 text-muted">Loading signal records…</div>
      ) : signalId ? (
        <SignalDetailComponent signalId={signalId} />
      ) : (
        <div className="p-4 text-muted">No stored signal for {signalSymbol} yet. Signals are persisted on every scan.</div>
      )}
    </div>
  );
}
