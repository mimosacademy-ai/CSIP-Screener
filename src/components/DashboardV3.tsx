"use client";

/**
 * Dashboard V3 — trading intelligence terminal.
 *
 * Sections: system status · live scan monitor · rating overview · rating
 * performance · ranked signal scanner (A>B>C) · presets · signal chart · AI analyst.
 *
 * Performance: one EventSource for prices, one EventSource for scan progress,
 * memoised rows, windowed table, lazy-loaded chart + AI panel.
 */
import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import dynamic from "next/dynamic";
import { useLivePrice, useStreamMeta, startPriceStream, stopPriceStream } from "@/lib/stream/priceStore";
import { validityLabel } from "@/lib/engine/validity";
import type { MatrixRow } from "@/lib/types";

const SignalDetailComponent = dynamic(() => import("./SignalDetail").then((m) => ({ default: m.SignalDetail })), {
  ssr: false,
  loading: () => <div className="p-4 text-muted">Loading signal analysis…</div>,
});
const AiAnalyst = dynamic(() => import("./AiAnalyst").then((m) => ({ default: m.AiAnalyst })), {
  ssr: false,
  loading: () => <div className="p-4 text-muted">Loading AI analyst…</div>,
});

type V3Signal = {
  id: number;
  signalId: string;
  symbol: string;
  exchange: string;
  provider: string | null;
  timeframe: string;
  direction: string;
  presetId: string | null;
  strategyVersion: string;
  score: number;
  rating: string;
  entryStatus: string;
  entryValidityReason: string;
  entryDistancePct: number | null;
  entryDistanceAtr: number | null;
  ageBars: number;
  triggerPrice: number | null;
  triggerType: string;
  entryZoneLow: number | null;
  entryZoneHigh: number | null;
  stopLoss: number | null;
  tp1: number | null;
  tp2: number | null;
  tp3: number | null;
  rrTp1: number;
  rrTp2: number;
  rrTp3: number;
  livePrice: number | null;
  livePriceStale: boolean;
  historicalWinRate: number | null;
  historicalSampleSize: number | null;
  historicalPeriodDays: number | null;
  detectedAt: string;
  confirmedAt: string | null;
  lastUpdatedAt: string;
  reasons: string[];
  gates: Array<{ name: string; pass: boolean; reason: string }>;
  scoreBreakdown: Array<{ key: string; label: string; weight: number; raw: number; weighted: number; detail: string }>;
  mtf: Array<{ tf: string; direction: string; score: number; ema200: string }>;
};

type V3SignalsResponse = {
  rows: V3Signal[];
  count: number;
  counts: { A: number; B: number; C: number; validEntries: number; waiting: number; invalidated: number };
  preset: { id: string; name: string; version: number; entryToleranceAtr: number; expiryCandles: number; minRating: string; minRiskReward: number };
  ranking: string;
  ratingModel: Record<string, string>;
  disclaimer: string;
};

type ProgressPayload = {
  jobId: number | null;
  status: string;
  presetId: string | null;
  totalPairs: number;
  totalTasks: number;
  completedTasks: number;
  successfulTasks: number;
  failedTasks: number;
  pendingTasks: number;
  processingTasks: number;
  completedPairs: number;
  signalsDetected: number;
  progressPct: number;
  durationMs: number | null;
  startedAt: string | null;
  completedAt: string | null;
  currentlyProcessing: string[];
  nextScanAt: number | null;
  secondsUntilNextScan: number | null;
  scanning: boolean;
  lastScanStatus: string | null;
  errorMessage: string | null;
  ts: number;
};

type RatingRow = {
  rating: string;
  totalSignals: number;
  active: number;
  closed: number;
  wins: number;
  losses: number;
  expired: number;
  invalidated: number;
  missed: number;
  winRate: number | null;
  avgR: number | null;
  totalR: number;
  profitFactor: number | null;
  maxDrawdownR: number;
  sampleSize: number;
  smallSample: boolean;
  confidenceInterval: [number, number] | null;
};

type AnalyticsResponse = {
  performance: {
    buckets: RatingRow[];
    totals: { totalSignals: number; active: number; closed: number; wins: number; losses: number; winRate: number | null; sampleSize: number };
    byTimeframe: Array<{ timeframe: string; totalSignals: number; closed: number; wins: number; losses: number; winRate: number | null; sampleSize: number; smallSample: boolean }>;
    byDirection: Array<{ direction: string; totalSignals: number; closed: number; wins: number; losses: number; winRate: number | null; sampleSize: number; smallSample: boolean }>;
    evaluationMethod: string;
    generatedAt: string;
  };
  method: string;
  warning: string;
};

type PresetSummary = {
  active: string;
  activeConfig: { id: string; name: string; version: number; preferredTimeframe: string; signalTimeframes: string[]; minRating: string; minRiskReward: number; entryToleranceAtr: number; expiryCandles: number; emphasis: string[] };
  presets: Array<{ id: string; name: string; version: number; builtIn: boolean; active: boolean; configuration: PresetSummary["activeConfig"] }>;
};

/* --------------------------------- helpers -------------------------------- */

const dec = (p: number | null | undefined) => {
  if (!p || !Number.isFinite(p)) return 4;
  if (Math.abs(p) >= 1000) return 2;
  const s = String(p);
  return s.includes(".") ? Math.min(8, Math.max(2, s.split(".")[1].length)) : 4;
};
const fmt = (v: number | null | undefined, d?: number) =>
  v === null || v === undefined || !Number.isFinite(v) ? "—" : Math.abs(v) >= 1000 ? v.toLocaleString(undefined, { maximumFractionDigits: 2 }) : v.toFixed(d ?? dec(v));
const compact = (v: number | null | undefined) => {
  if (v === null || v === undefined || !Number.isFinite(v)) return "—";
  if (Math.abs(v) >= 1e9) return `${(v / 1e9).toFixed(2)}B`;
  if (Math.abs(v) >= 1e6) return `${(v / 1e6).toFixed(1)}M`;
  if (Math.abs(v) >= 1e3) return `${(v / 1e3).toFixed(1)}K`;
  return v.toFixed(0);
};
const mmss = (sec: number) => {
  const s = Math.max(0, Math.floor(sec));
  return `${String(Math.floor(s / 60)).padStart(2, "0")}:${String(s % 60).padStart(2, "0")}`;
};
const when = (v: string | null | undefined) => (v ? new Date(v).toISOString().replace("T", " ").slice(11, 19) : "—");

/* ------------------------------- components ------------------------------- */

const Countdown = memo(function Countdown({ initial }: { initial: ProgressPayload | null }) {
  const [skew, setSkew] = useState(0);
  const [now, setNow] = useState(Date.now());
  const [next, setNext] = useState<number | null>(initial?.nextScanAt ?? null);
  const [scanning, setScanning] = useState(initial?.scanning ?? false);
  const [status, setStatus] = useState<string>(initial?.status ?? "IDLE");

  useEffect(() => {
    let alive = true;
    const load = async () => {
      try {
        const res = await fetch("/api/schedule", { cache: "no-store" });
        if (!res.ok) return;
        const j = (await res.json()) as { serverTime: number; nextScanAt: number | null; scanning: boolean; lastScanStatus: string | null };
        if (alive) {
          setSkew(Date.now() - j.serverTime);
          setNext(j.nextScanAt);
          setScanning(j.scanning);
          setStatus(j.lastScanStatus ?? "IDLE");
        }
      } catch {
        /* keep last */
      }
    };
    void load();
    const t = setInterval(load, 20_000);
    const c = setInterval(() => setNow(Date.now()), 1000);
    return () => {
      alive = false;
      clearInterval(t);
      clearInterval(c);
    };
  }, []);

  // adopt authoritative next-run only when it actually changes (no false resets)
  useEffect(() => {
    if (initial?.nextScanAt && initial.nextScanAt !== next) setNext(initial.nextScanAt);
    if (initial) {
      setScanning(initial.scanning);
      setStatus(initial.status);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initial?.nextScanAt, initial?.ts]);

  const serverNow = now - skew;
  if (scanning) return <span className="pending">SCANNING…</span>;
  if (next === null) return <span className="pending">—</span>;
  const remaining = (next - serverNow) / 1000;
  if (remaining <= 0) return <span className="pending">STARTING…</span>;
  return (
    <span className={status === "PARTIAL_FAILURE" ? "pending" : ""} title={`next scan ${new Date(next).toISOString()}`}>
      {mmss(remaining)}
    </span>
  );
});

const PriceCell = memo(function PriceCell({ symbol, fallback }: { symbol: string; fallback: number | null }) {
  const lp = useLivePrice(symbol);
  if (!lp) return <span className="text-muted">{fmt(fallback)}</span>;
  return (
    <span className={lp.direction === "UP" ? "bull" : lp.direction === "DOWN" ? "bear" : ""} title={`${lp.provider} · ${new Date(lp.updatedAt).toISOString().slice(11, 19)} UTC${lp.stale ? " · STALE" : ""}`}>
      {fmt(lp.price, dec(lp.price))}
      {lp.stale && <span className="badge badge-pending ml-1">STALE</span>}
    </span>
  );
});

const SigRow = memo(function SigRow({ r, onSelect, rank }: { r: V3Signal; onSelect: (r: V3Signal) => void; rank: number }) {
  const v = validityLabel(r.entryStatus);
  const tone = v.tone === "bull" ? "badge-bull" : v.tone === "bear" ? "badge-bear" : v.tone === "pending" ? "badge-pending" : "badge-neutral";
  return (
    <tr onClick={() => onSelect(r)} className="cursor-pointer">
      <td className="text-muted">{rank}</td>
      <td className="font-medium">{r.symbol}</td>
      <td style={{ textAlign: "right" }}>
        <PriceCell symbol={r.symbol} fallback={r.livePrice} />
      </td>
      <td style={{ textAlign: "center" }}>
        <span className={`badge ${r.direction === "LONG" ? "badge-bull" : "badge-bear"}`}>{r.direction}</span>
      </td>
      <td style={{ textAlign: "center" }}>{r.timeframe.toUpperCase()}</td>
      <td style={{ textAlign: "center" }}>{r.score}</td>
      <td style={{ textAlign: "center" }}>
        <span className={`badge ${r.rating === "A" ? "badge-bull" : r.rating === "B" ? "badge-pending" : "badge-neutral"}`}>{r.rating}</span>
      </td>
      <td style={{ textAlign: "center" }} title={r.entryValidityReason}>
        <span className={`badge ${tone}`}>{v.text}</span>
      </td>
      <td style={{ textAlign: "right" }} title={`${r.triggerType} trigger`}>
        {fmt(r.triggerPrice)}
        <span className="text-muted"> {r.triggerType === "PULLBACK" ? "⤓" : "⤒"}</span>
      </td>
      <td style={{ textAlign: "right" }} className={r.entryDistancePct === null || r.entryDistancePct <= 100 ? "" : "bear"}>
        {r.entryDistancePct === null ? "—" : `${r.entryDistancePct.toFixed(3)}%`}
      </td>
      <td style={{ textAlign: "right" }} className="bear">
        {fmt(r.stopLoss)}
      </td>
      <td style={{ textAlign: "right" }} className="bull">
        {fmt(r.tp1)}
      </td>
      <td style={{ textAlign: "right" }} className="bull">
        {fmt(r.tp2)}
      </td>
      <td style={{ textAlign: "right" }} className="bull">
        {fmt(r.tp3)}
      </td>
      <td style={{ textAlign: "right" }} className="text-muted">
        {r.rrTp1.toFixed(2)}R
      </td>
      <td style={{ textAlign: "right" }} className="text-muted">
        {r.historicalWinRate === null ? <span className="pending">PENDING</span> : `${(r.historicalWinRate * 100).toFixed(1)}%`}
      </td>
      <td style={{ textAlign: "right" }} className="text-muted">
        {r.historicalSampleSize ?? "—"}
      </td>
      <td style={{ textAlign: "right" }} className="text-muted" title={`${r.ageBars} signal-TF candles since confirmation`}>
        {r.ageBars}c
      </td>
      <td style={{ textAlign: "left" }} className="text-muted">
        {when(r.lastUpdatedAt)}
      </td>
    </tr>
  );
});

/* ------------------------------- dashboard -------------------------------- */

export function DashboardV3() {
  const [matrix, setMatrix] = useState<{ rows: Array<MatrixRow & { livePrice: unknown }>; provider: { active: string; status: string; turnoverSource: string; binanceMode: string; reports: Array<{ id: string; label: string; role: string; status: string; detail: string }> }; settings: { universeSize: number }; schedule: { lastScanStatus: string | null; lastScanDurationMs: number | null; scanIntervalSeconds: number } } | null>(null);
  const [signals, setSignals] = useState<V3SignalsResponse | null>(null);
  const [progress, setProgress] = useState<ProgressPayload | null>(null);
  const [analytics, setAnalytics] = useState<AnalyticsResponse | null>(null);
  const [presets, setPresets] = useState<PresetSummary | null>(null);
  const [selected, setSelected] = useState<V3Signal | null>(null);
  const [aiOpen, setAiOpen] = useState(false);
  const [aiExpanded, setAiExpanded] = useState(false);
  const [filters, setFilters] = useState({ rating: "", direction: "", tf: "", entryStatus: "", minRR: 0, minWinRate: 0, minSample: 0, search: "" });
  const [debouncedSearch, setDebouncedSearch] = useState("");
  const [pageSize, setPageSize] = useState(50);
  const [scanBusy, setScanBusy] = useState(false);
  const [scanMsg, setScanMsg] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const meta = useStreamMeta();
  const sentinel = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    startPriceStream();
    return () => stopPriceStream();
  }, []);

  useEffect(() => {
    const t = setTimeout(() => setDebouncedSearch(filters.search), 250);
    return () => clearTimeout(t);
  }, [filters.search]);

  const loadSignals = useCallback(async () => {
    const p = new URLSearchParams();
    if (filters.rating) p.set("rating", filters.rating);
    if (filters.direction) p.set("direction", filters.direction);
    if (filters.tf) p.set("tf", filters.tf);
    if (filters.entryStatus) p.set("entryStatus", filters.entryStatus);
    if (filters.minRR > 0) p.set("minRR", String(filters.minRR));
    if (filters.minWinRate > 0) p.set("minWinRate", String(filters.minWinRate));
    if (filters.minSample > 0) p.set("minSample", String(filters.minSample));
    try {
      const res = await fetch(`/api/v3/signals?${p.toString()}`, { cache: "no-store" });
      if (res.ok) setSignals((await res.json()) as V3SignalsResponse);
    } catch {
      /* keep last */
    }
  }, [filters]);

  const loadRest = useCallback(async () => {
    try {
      const [m, a, p] = await Promise.all([
        fetch("/api/matrix", { cache: "no-store" }),
        fetch("/api/analytics", { cache: "no-store" }),
        fetch("/api/presets", { cache: "no-store" }),
      ]);
      if (m.ok) setMatrix((await m.json()) as never);
      if (a.ok) setAnalytics((await a.json()) as AnalyticsResponse);
      if (p.ok) setPresets((await p.json()) as PresetSummary);
    } catch {
      /* keep last */
    }
  }, []);

  useEffect(() => {
    void loadSignals();
    void loadRest().then(() => setLoading(false));
    const t = setInterval(() => void loadSignals(), 15_000);
    return () => clearInterval(t);
  }, [loadSignals, loadRest]);

  useEffect(() => {
    void loadSignals();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [filters.rating, filters.direction, filters.tf, filters.entryStatus, filters.minRR, filters.minWinRate, filters.minSample]);

  // scan progress SSE (real backend counters, never simulated)
  useEffect(() => {
    const es = new EventSource("/api/stream/progress");
    es.addEventListener("progress", (ev) => {
      try {
        setProgress(JSON.parse((ev as MessageEvent).data) as ProgressPayload);
      } catch {
        /* ignore */
      }
    });
    es.onerror = () => {
      /* EventSource auto-reconnects */
    };
    return () => es.close();
  }, []);

  useEffect(() => {
    const el = sentinel.current;
    if (!el) return;
    const io = new IntersectionObserver((e) => {
      if (e[0]?.isIntersecting) setPageSize((p) => Math.min((signals?.rows.length ?? 0), p + 40));
    });
    io.observe(el);
    return () => io.disconnect();
  }, [signals?.rows.length]);

  const filtered = useMemo(() => {
    const rows = signals?.rows ?? [];
    if (!debouncedSearch) return rows;
    return rows.filter((r) => r.symbol.includes(debouncedSearch.toUpperCase()));
  }, [signals, debouncedSearch]);
  const visible = useMemo(() => filtered.slice(0, pageSize), [filtered, pageSize]);

  const scanNow = useCallback(async () => {
    setScanBusy(true);
    setScanMsg(null);
    try {
      const res = await fetch("/api/schedule?refresh=0", { method: "POST" });
      const j = (await res.json()) as { accepted?: boolean; reason?: string; runId?: number };
      setScanMsg(res.ok && j.accepted ? `Full 3-timeframe scan started (job ${j.runId}).` : `Scan not started: ${j.reason ?? "unknown"}`);
    } catch (err) {
      setScanMsg(`Could not start scan: ${(err as Error).message}`);
    } finally {
      setScanBusy(false);
    }
  }, []);

  const setPreset = useCallback(async (id: string) => {
    await fetch("/api/presets", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ action: "select", id }) });
    await loadRest();
    await loadSignals();
  }, [loadRest, loadSignals]);

  const ratingCounts = signals?.counts ?? { A: 0, B: 0, C: 0, validEntries: 0, waiting: 0, invalidated: 0 };
  const tasksPct = progress?.progressPct ?? 0;
  const totalTasksExpected = (matrix?.settings.universeSize ?? 150) * 3;

  return (
    <div className="p-3 space-y-3">
      {/* ---------- SECTION A: system status ---------- */}
      <div className="grid grid-cols-2 md:grid-cols-4 xl:grid-cols-8 gap-2">
        <Stat label="Primary datasource" value={`${matrix?.provider.active ?? "—"} ${matrix?.provider.status === "CONNECTED" ? "LIVE" : matrix?.provider.status ?? ""}`} tone={matrix?.provider.status === "CONNECTED" ? "bull" : matrix?.provider.status === "DEGRADED" ? "pending" : "bear"} sub={`mode ${matrix?.provider.binanceMode ?? ""} · turnover ${matrix?.provider.turnoverSource?.replace("BINANCE_", "") ?? ""}`} />
        <Stat label="Bybit fallback" value={secondary(matrix?.provider.reports)} sub="standby · never mixed with Binance data" />
        <Stat label="Live prices" value={meta.connected ? `${meta.provider} LIVE` : "RECONNECTING"} tone={meta.connected ? "bull" : "bear"} sub={`${meta.symbols} symbols · ${meta.staleSymbols} stale · ${meta.reconnects} reconnects`} />
        <Stat label="Scanner status" value={progress?.scanning ? "SCANNING" : (progress?.status ?? "IDLE")} tone={progress?.status === "COMPLETED" ? "bull" : progress?.status === "PARTIAL_FAILURE" ? "pending" : progress?.status === "FAILED" ? "bear" : undefined} sub={`interval ${matrix?.schedule.scanIntervalSeconds ?? 300}s`} />
        <Stat label="Pairs monitored" value={matrix?.rows.length ?? 0} sub={`universe ${matrix?.settings.universeSize ?? 150} · 3 TFs each`} />
        <Stat label="Total TF tasks" value={totalTasksExpected} sub={`${progress?.totalTasks ?? 0} scheduled in last scan`} />
        <Stat label="Next auto scan" value={<Countdown initial={progress} />} sub="backend-authoritative" />
        <Stat label="Rated signals" value={`${ratingCounts.A}A · ${ratingCounts.B}B · ${ratingCounts.C}C`} sub={`${ratingCounts.validEntries} valid · ${ratingCounts.waiting} waiting`} />
      </div>

      {/* ---------- SECTION B: live scan monitor ---------- */}
      <div className="panel p-3">
        <div className="flex items-center gap-3 mb-2">
          <span className="text-[11px] uppercase tracking-wider text-muted">Live scan monitor</span>
          <span className={`badge ${progress?.status === "COMPLETED" ? "badge-bull" : progress?.status === "PARTIAL_FAILURE" ? "badge-pending" : progress?.status === "FAILED" ? "badge-bear" : "badge-neutral"}`}>
            {progress?.status ?? "IDLE"}
          </span>
          {progress?.presetId && <span className="badge badge-neutral">{progress.presetId}</span>}
          <span className="text-[10px] text-muted ml-auto">SSE stream · counters read from scan_jobs/scan_tasks</span>
        </div>
        <div className="h-2 rounded-full bg-[#12151b] overflow-hidden mb-2">
          <div className="h-full transition-all duration-500" style={{ width: `${Math.min(100, tasksPct)}%`, background: progress?.failedTasks ? "linear-gradient(90deg,#16c784,#f0b90b)" : "#16c784" }} />
        </div>
        <div className="grid grid-cols-2 md:grid-cols-4 xl:grid-cols-8 gap-x-5 gap-y-1 text-[11px]">
          <Kv k="Total coins" v={`${progress?.totalPairs ?? 0}`} />
          <Kv k="Total TF tasks" v={`${progress?.totalTasks ?? 0}`} />
          <Kv k="Coins completed" v={`${progress?.completedPairs ?? 0} / ${progress?.totalPairs ?? 0}`} />
          <Kv k="Tasks completed" v={`${progress?.completedTasks ?? 0} / ${progress?.totalTasks ?? 0}`} />
          <Kv k="Currently processing" v={`${progress?.processingTasks ?? 0}${progress?.currentlyProcessing?.length ? ` (${progress.currentlyProcessing.slice(0, 3).join(", ")})` : ""}`} />
          <Kv k="Pending tasks" v={`${progress?.pendingTasks ?? 0}`} />
          <Kv k="Successful / failed" v={`${progress?.successfulTasks ?? 0} / ${progress?.failedTasks ?? 0}`} tone={(progress?.failedTasks ?? 0) > 0 ? "bear" : undefined} />
          <Kv k="Scan progress" v={`${tasksPct.toFixed(1)}%`} tone="bull" />
          <Kv k="Duration" v={progress?.durationMs ? `${(progress.durationMs / 1000).toFixed(1)}s` : "—"} />
          <Kv k="Signals captured" v={`${progress?.signalsDetected ?? 0}`} tone="bull" />
          <Kv k="Next auto scan" v={progress?.scanning ? "in progress" : progress?.nextScanAt ? mmss((progress.nextScanAt - (Date.now() - 0)) / 1000) : "—"} />
          <Kv k="Last completed" v={when(progress?.completedAt)} />
          <Kv k="Formula" v="completed / total × 100" />
        </div>
        {progress?.errorMessage && <div className="bear text-[10px] mt-2">Last scan errors: {progress.errorMessage.slice(0, 220)}</div>}
        <div className="flex gap-2 mt-2">
          <button className="btn btn-primary" onClick={scanNow} disabled={scanBusy || progress?.scanning}>
            {scanBusy || progress?.scanning ? "SCANNING…" : "SCAN NOW"}
          </button>
          <button className="btn" onClick={() => setAiOpen(!aiOpen)}>
            {aiOpen ? "Hide AI analyst" : "AI analyst"}
          </button>
        </div>
        {scanMsg && <div className="text-[10px] pending mt-1">{scanMsg}</div>}
      </div>

      {/* ---------- SECTION C + F: rating overview + presets ---------- */}
      <div className="grid grid-cols-1 xl:grid-cols-4 gap-3">
        <div className="panel p-3 xl:col-span-3">
          <div className="text-[11px] uppercase tracking-wider text-muted mb-2">Signal rating overview</div>
          <div className="grid grid-cols-2 md:grid-cols-6 gap-x-5 gap-y-1 text-[11px]">
            <Kv k="Rating A (80-100)" v={`${ratingCounts.A}`} tone="bull" />
            <Kv k="Rating B (65-79)" v={`${ratingCounts.B}`} tone="pending" />
            <Kv k="Rating C (50-64)" v={`${ratingCounts.C}`} />
            <Kv k="Valid entries" v={`${ratingCounts.validEntries}`} tone="bull" />
            <Kv k="Waiting for entry" v={`${ratingCounts.waiting}`} tone="pending" />
            <Kv k="Invalidated / missed" v={`${ratingCounts.invalidated}`} tone="bear" />
          </div>
          <div className="text-[10px] text-muted mt-2 leading-relaxed">
            Rating measures technical setup quality only. It is <span className="pending">NOT a win probability</span> — a score of 90 is not a 90% chance of
            winning. Historical win rate is computed separately from resolved outcomes with its sample size. Below 50 a setup is shown as WAIT / LOW
            CONFIDENCE and is never presented as actionable.
          </div>
        </div>
        <div className="panel p-3">
          <div className="text-[11px] uppercase tracking-wider text-muted mb-2">Trading preset</div>
          <div className="flex flex-wrap gap-1.5">
            {(presets?.presets ?? []).map((p) => (
              <button key={p.id} className={presets?.active === p.id ? "btn btn-primary" : "btn"} onClick={() => void setPreset(p.id)}>
                {p.name} {p.builtIn ? "" : "(custom)"}
              </button>
            ))}
          </div>
          {presets?.activeConfig && (
            <div className="text-[10px] text-muted mt-2 space-y-0.5">
              <div>
                v{presets.activeConfig.version} · preferred TF {presets.activeConfig.preferredTimeframe.toUpperCase()} · min rating {presets.activeConfig.minRating} · RR ≥ {presets.activeConfig.minRiskReward}
              </div>
              <div>
                entry tolerance {presets.activeConfig.entryToleranceAtr}×ATR14 · expiry {presets.activeConfig.expiryCandles} signal-TF candles
              </div>
              <div>signal TFs: {presets.activeConfig.signalTimeframes.map((t) => t.toUpperCase()).join(" / ")}</div>
              {presets.activeConfig.emphasis.map((e, i) => (
                <div key={i}>· {e}</div>
              ))}
            </div>
          )}
        </div>
      </div>

      {/* ---------- SECTION D: rating performance table ---------- */}
      <div className="panel">
        <div className="px-3 py-2 border-b border-[#1e2430] text-[11px] uppercase tracking-wider text-muted">
          Signal rating performance <span className="text-[10px] normal-case text-muted ml-2">· from actual signal records</span>
        </div>
        <table className="grid-table">
          <thead>
            <tr>
              <th style={{ textAlign: "left" }}>Rating</th>
              <th style={{ textAlign: "right" }}>Total signals</th>
              <th style={{ textAlign: "right" }}>Active</th>
              <th style={{ textAlign: "right" }}>Closed</th>
              <th style={{ textAlign: "right" }}>Wins</th>
              <th style={{ textAlign: "right" }}>Losses</th>
              <th style={{ textAlign: "right" }}>Expired</th>
              <th style={{ textAlign: "right" }}>Invalidated</th>
              <th style={{ textAlign: "right" }}>Win rate</th>
              <th style={{ textAlign: "right" }}>95% CI</th>
              <th style={{ textAlign: "right" }}>Avg R</th>
              <th style={{ textAlign: "right" }}>Profit factor</th>
              <th style={{ textAlign: "right" }}>Max DD</th>
              <th style={{ textAlign: "left" }}>Sample</th>
            </tr>
          </thead>
          <tbody>
            {(analytics?.performance.buckets ?? []).filter((b) => b.rating !== "NONE" || b.totalSignals > 0).map((b) => (
              <tr key={b.rating}>
                <td>
                  <span className={`badge ${b.rating === "A" ? "badge-bull" : b.rating === "B" ? "badge-pending" : "badge-neutral"}`}>{b.rating}</span>
                </td>
                <td style={{ textAlign: "right" }}>{b.totalSignals}</td>
                <td style={{ textAlign: "right" }}>{b.active}</td>
                <td style={{ textAlign: "right" }}>{b.closed}</td>
                <td style={{ textAlign: "right" }} className="bull">
                  {b.wins}
                </td>
                <td style={{ textAlign: "right" }} className="bear">
                  {b.losses}
                </td>
                <td style={{ textAlign: "right" }} className="text-muted">
                  {b.expired}
                </td>
                <td style={{ textAlign: "right" }} className="text-muted">
                  {b.invalidated + b.missed}
                </td>
                <td style={{ textAlign: "right" }}>{b.winRate === null ? <span className="pending">NO DATA</span> : `${b.winRate.toFixed(1)}%`}</td>
                <td style={{ textAlign: "right" }} className="text-muted">
                  {b.confidenceInterval ? `${b.confidenceInterval[0].toFixed(1)}–${b.confidenceInterval[1].toFixed(1)}%` : "—"}
                </td>
                <td style={{ textAlign: "right" }}>{b.avgR === null ? "—" : `${b.avgR.toFixed(3)}R`}</td>
                <td style={{ textAlign: "right" }}>{b.profitFactor === null ? "—" : Number.isFinite(b.profitFactor) ? b.profitFactor.toFixed(2) : "∞"}</td>
                <td style={{ textAlign: "right" }}>{b.maxDrawdownR.toFixed(2)}R</td>
                <td className={b.smallSample ? "pending" : "bull"} style={{ textAlign: "left" }}>
                  n={b.sampleSize}
                  {b.smallSample ? " (SMALL)" : ""}
                </td>
              </tr>
            ))}
            <tr>
              <td className="font-medium">TOTAL</td>
              <td style={{ textAlign: "right" }}>{analytics?.performance.totals.totalSignals ?? 0}</td>
              <td style={{ textAlign: "right" }}>{analytics?.performance.totals.active ?? 0}</td>
              <td style={{ textAlign: "right" }}>{analytics?.performance.totals.closed ?? 0}</td>
              <td style={{ textAlign: "right" }} className="bull">
                {analytics?.performance.totals.wins ?? 0}
              </td>
              <td style={{ textAlign: "right" }} className="bear">
                {analytics?.performance.totals.losses ?? 0}
              </td>
              <td colSpan={2} />
              <td style={{ textAlign: "right" }}>{analytics?.performance.totals.winRate === null || analytics?.performance.totals.winRate === undefined ? <span className="pending">NO DATA</span> : `${analytics.performance.totals.winRate.toFixed(1)}%`}</td>
              <td colSpan={4} />
              <td style={{ textAlign: "left" }} className={((analytics?.performance.totals.sampleSize ?? 0) < 30) ? "pending" : "bull"}>
                n={analytics?.performance.totals.sampleSize ?? 0}
              </td>
            </tr>
          </tbody>
        </table>
        <div className="px-3 py-2 text-[10px] text-muted leading-relaxed">
          {analytics?.method ?? "Win rate = Wins / (Wins + Losses) × 100. Expired, invalidated, missed and unresolved signals are tracked separately and excluded from the denominator."}
          {analytics?.performance.byTimeframe?.length ? (
            <div className="mt-1">
              By timeframe:{" "}
              {analytics.performance.byTimeframe.map((t) => `${t.timeframe.toUpperCase()} ${t.winRate === null ? "n/a" : `${t.winRate.toFixed(1)}%`} (n=${t.sampleSize})`).join(" · ")}
            </div>
          ) : null}
        </div>
      </div>

      {/* ---------- SECTION G: selected signal chart ---------- */}
      {selected && (
        <div className="panel">
          <div className="px-3 py-2 border-b border-[#1e2430] flex items-center gap-3">
            <span className="text-[11px] uppercase tracking-wider text-muted">SIGNAL CHART</span>
            <span className="font-medium">{selected.symbol}</span>
            <span className={`badge ${selected.direction === "LONG" ? "badge-bull" : "badge-bear"}`}>{selected.direction}</span>
            <span className="badge badge-neutral">{selected.timeframe.toUpperCase()}</span>
            <span className="badge badge-neutral">
              {selected.score} · {selected.rating}
            </span>
            <div className="ml-auto flex gap-2">
              <button className="btn" onClick={() => setAiOpen(true)}>
                Ask AI about this signal
              </button>
              <button className="btn" onClick={() => setSelected(null)}>
                Close (disposes chart)
              </button>
            </div>
          </div>
          <SignalDetailComponent signalId={selected.signalId} />
        </div>
      )}

      {/* ---------- SECTION H: AI analyst ---------- */}
      {aiOpen && (
        <div className="panel">
          <AiAnalyst contextSignalId={selected?.signalId ?? null} onClose={() => setAiOpen(false)} expanded={aiExpanded} />
        </div>
      )}

      {/* ---------- filters ---------- */}
      <div className="panel p-3 grid grid-cols-2 md:grid-cols-4 xl:grid-cols-9 gap-2 text-[11px]">
        <label className="flex flex-col gap-1">
          <span className="text-muted">Rating</span>
          <select value={filters.rating} onChange={(e) => setFilters({ ...filters, rating: e.target.value })}>
            <option value="">All (A/B/C)</option>
            <option value="A">Rating A</option>
            <option value="B">Rating B</option>
            <option value="C">Rating C</option>
          </select>
        </label>
        <label className="flex flex-col gap-1">
          <span className="text-muted">Direction</span>
          <select value={filters.direction} onChange={(e) => setFilters({ ...filters, direction: e.target.value })}>
            <option value="">All</option>
            <option value="LONG">LONG</option>
            <option value="SHORT">SHORT</option>
          </select>
        </label>
        <label className="flex flex-col gap-1">
          <span className="text-muted">Timeframe</span>
          <select value={filters.tf} onChange={(e) => setFilters({ ...filters, tf: e.target.value })}>
            <option value="">M15 + H1 + H4</option>
            <option value="15m">M15</option>
            <option value="1h">H1</option>
            <option value="4h">H4</option>
          </select>
        </label>
        <label className="flex flex-col gap-1">
          <span className="text-muted">Entry validity</span>
          <select value={filters.entryStatus} onChange={(e) => setFilters({ ...filters, entryStatus: e.target.value })}>
            <option value="">All</option>
            <option value="VALID">VALID ENTRY</option>
            <option value="WAITING">WAITING FOR ENTRY</option>
            <option value="OPEN_RATED">VALID + WAITING</option>
            <option value="TRIGGERED">TRIGGERED</option>
            <option value="MISSED_ENTRY">MISSED ENTRY</option>
            <option value="EXPIRED">EXPIRED</option>
            <option value="INVALIDATED">INVALIDATED</option>
          </select>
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
          <span className="text-muted">Search pair</span>
          <input placeholder="BTC" value={filters.search} onChange={(e) => setFilters({ ...filters, search: e.target.value })} />
        </label>
        <label className="flex flex-col gap-1 justify-end">
          <span className="text-muted">{filtered.length} ranked signals</span>
        </label>
      </div>

      {/* ---------- SECTION E: ranked signal scanner ---------- */}
      <div className="panel overflow-auto" style={{ maxHeight: "62vh" }}>
        <table className="grid-table">
          <thead>
            <tr>
              <th style={{ textAlign: "left" }}>Rank</th>
              <th style={{ textAlign: "left" }}>Pair</th>
              <th style={{ textAlign: "right" }}>Live Price</th>
              <th style={{ textAlign: "center" }}>Direction</th>
              <th style={{ textAlign: "center" }}>TF</th>
              <th style={{ textAlign: "center" }}>Score</th>
              <th style={{ textAlign: "center" }}>Rating</th>
              <th style={{ textAlign: "center" }}>Entry Validity</th>
              <th style={{ textAlign: "right" }}>Trigger</th>
              <th style={{ textAlign: "right" }}>Entry Distance</th>
              <th style={{ textAlign: "right" }}>Stop Loss</th>
              <th style={{ textAlign: "right" }}>TP1</th>
              <th style={{ textAlign: "right" }}>TP2</th>
              <th style={{ textAlign: "right" }}>TP3</th>
              <th style={{ textAlign: "right" }}>R:R</th>
              <th style={{ textAlign: "right" }}>Hist. Win Rate</th>
              <th style={{ textAlign: "right" }}>Sample</th>
              <th style={{ textAlign: "right" }}>Age</th>
              <th style={{ textAlign: "left" }}>Updated</th>
            </tr>
          </thead>
          <tbody>
            {loading && (
              <tr>
                <td colSpan={19} className="text-muted p-4">
                  Loading ranked signals…
                </td>
              </tr>
            )}
            {!loading && visible.length === 0 && (
              <tr>
                <td colSpan={19} className="text-muted p-4">
                  No qualifying signals match the current filters.
                </td>
              </tr>
            )}
            {!loading && visible.map((r, i) => <SigRow key={r.signalId} r={r} onSelect={setSelected} rank={i + 1} />)}
          </tbody>
        </table>
        <div ref={sentinel} />
        <div className="px-3 py-2 text-[10px] text-muted">
          Ranking: {signals?.ranking ?? "rating bucket → score → entry validity → RR → freshness"}. Showing {visible.length} of {filtered.length} signals.{" "}
          {signals?.preset ? `Active preset: ${signals.preset.name} (entry tolerance ${signals.preset.entryToleranceAtr}×ATR, expiry ${signals.preset.expiryCandles} candles).` : ""}
        </div>
      </div>

      <p className="text-[10px] text-muted leading-relaxed px-1">
        {signals?.disclaimer ?? "Rating measures technical setup quality; it is NOT a win probability."} Entry distance is computed from the cached live
        Binance price against the original trigger; indicator values are never recomputed on a price tick. Datasource: {matrix?.provider.active ?? "—"} (
        {matrix?.provider.status ?? "—"}), Bybit/OKX standby.
      </p>
    </div>
  );
}

function secondary(reports?: Array<{ id: string; status: string }>) {
  const bybit = reports?.find((r) => r.id === "BYBIT");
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

function Kv({ k, v, tone }: { k: string; v: React.ReactNode; tone?: "bull" | "bear" | "pending" }) {
  return (
    <div>
      <span className="text-muted">{k}: </span>
      <span className={tone === "bull" ? "bull" : tone === "bear" ? "bear" : ""}>{v}</span>
    </div>
  );
}
