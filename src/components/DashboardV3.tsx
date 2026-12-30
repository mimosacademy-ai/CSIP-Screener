"use client";

/**
 * Home page. The market and how much of it is watched, the confirmed signals, the setups that may
 * become one, the watchlist, then the board: every pair and timeframe
 * with one cell per condition, so it is plain what each setup still lacks.
 */
import { Fragment, useCallback, useEffect, useMemo, useState } from "react";
import dynamic from "next/dynamic";
import Link from "next/link";
import { startPriceStream, stopPriceStream } from "@/lib/stream/priceStore";
import { GATE_COLUMNS, OLD_MS } from "@/lib/gates";
import type { Coverage, CoverageBrief } from "@/lib/coverage";
import { type Json, useApi } from "@/lib/useApi";
import type { BoardResponse, BoardRow } from "@/lib/types";
import { whileVisible } from "@/lib/visible";
import { CoveragePanel } from "./CoveragePanel";
import { Dossier } from "./Dossier";
import { MarketOverview } from "./MarketOverview";
import { RankedSignals } from "./RankedSignals";
import { Opportunities } from "./Opportunities";
import { RecentSetups } from "./RecentSetups";
import { SetupLists } from "./SetupLists";
import { SignalCards } from "./SignalCards";
import { GateList, LivePrice, utc } from "./ui";

const SignalDetail = dynamic(() => import("./SignalDetail").then((m) => m.SignalDetail), {
  ssr: false,
  loading: () => <p className="text-muted">Loading the signal…</p>,
});
const AiAnalyst = dynamic(() => import("./AiAnalyst").then((m) => m.AiAnalyst), { ssr: false });

type Progress = {
  status: string;
  totalTasks: number;
  completedTasks: number;
  failedTasks: number;
  completedAt: string | null;
  nextScanAt: number | null;
  scanning: boolean;
  errorMessage: string | null;
  jobId: number | null;
};

type Presets = { active: string; presets: Array<{ id: string; name: string }> };

const startsGroup = (i: number) => i === 0 || GATE_COLUMNS[i].group !== GATE_COLUMNS[i - 1].group;

const getJson = async <T,>(url: string): Promise<T | null> => {
  try {
    const res = await fetch(url, { cache: "no-store" });
    return res.ok ? ((await res.json()) as T) : null;
  } catch {
    return null; // keep what is on screen; the next poll retries
  }
};

export function DashboardV3() {
  const [board, setBoard] = useState<BoardResponse | null>(null);
  /** When the board on screen was read from the market, if that is too long ago to act on. */
  const [oldSince, setOldSince] = useState<string | null>(null);
  const [progress, setProgress] = useState<Progress | null>(null);
  const [presets, setPresets] = useState<Presets | null>(null);
  const [selected, setSelected] = useState<{ signalId: string; published: boolean } | null>(null);
  const [aiOpen, setAiOpen] = useState(false);
  const [tf, setTf] = useState("");
  const [side, setSide] = useState("");
  const [search, setSearch] = useState("");
  const [expanded, setExpanded] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  // The counts are small and asked for often. The lists change with a scan, and their previews once a minute.
  const coverage = useApi<Json<CoverageBrief>>("/api/v3/coverage?brief=1", 15_000);
  const setups = useApi<Json<Coverage>>("/api/v3/coverage", 60_000);
  const { reload: reloadSetups } = setups;

  const loadBoard = useCallback(async () => {
    const r = await getJson<BoardResponse>("/api/v3/board");
    if (!r) return;
    setBoard(r);
    const newest = Math.max(0, ...r.rows.map((x) => Date.parse(x.checkedAt)));
    setOldSince(newest && Date.now() - newest > OLD_MS ? new Date(newest).toISOString() : null);
  }, []);

  useEffect(() => {
    startPriceStream();
    void (async () => {
      const [, p] = await Promise.all([loadBoard(), getJson<Presets>("/api/presets")]);
      if (p) setPresets(p);
    })();
    const end = whileVisible(() => {
      const es = new EventSource("/api/stream/progress");
      es.addEventListener("progress", (ev) => setProgress(JSON.parse((ev as MessageEvent).data) as Progress));
      return () => es.close();
    });
    return () => {
      end();
      stopPriceStream();
    };
  }, [loadBoard]);

  // A finished scan is the only thing that changes the board.
  const finished = progress && !progress.scanning ? progress.jobId : null;
  useEffect(() => {
    if (finished === null) return;
    const t = setTimeout(() => {
      void loadBoard();
      void reloadSetups();
    }, 0);
    return () => clearTimeout(t);
  }, [finished, loadBoard, reloadSetups]);

  const stopped = progress !== null && !progress.scanning && progress.status === "FAILED";

  const rows = useMemo(
    () =>
      (board?.rows ?? []).filter(
        (r) => (!tf || r.timeframe === tf) && (!side || r.detail.direction === side) && (!search || r.symbol.includes(search.toUpperCase())),
      ),
    [board, tf, side, search],
  );

  const scanNow = async () => {
    setMessage("Scan started.");
    const res = await fetch("/api/schedule", { method: "POST" });
    const j = (await res.json()) as { accepted?: boolean; reason?: string | null };
    setMessage(j.accepted ? null : `Scan did not run: ${j.reason ?? "unknown reason"}`);
    await loadBoard();
  };
  const choosePreset = async (id: string) => {
    const res = await fetch("/api/presets", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ action: "select", id }) });
    if (!res.ok) return setMessage("The preset could not be changed. Try again.");
    setPresets((p) => (p ? { ...p, active: id } : p));
    setMessage("Preset changed. The board updates after the next scan.");
  };

  if (selected) {
    return (
      <div className="page">
        {selected.published ? <SignalDetail signalId={selected.signalId} onBack={() => setSelected(null)} /> : <Dossier signalId={selected.signalId} onBack={() => setSelected(null)} />}
      </div>
    );
  }

  return (
    <div className="page space-y-12">
      <div className="flex flex-wrap items-end gap-x-6 gap-y-3">
        <div className="min-w-0 flex-1 basis-80">
          <h1>{oldSince ? (stopped ? "The market has not been checked" : "Checking the market now") : board ? headline(board) : "Signals"}</h1>
          <ScanLine progress={progress} />
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <label className="flex items-center gap-2">
            <span className="text-muted">Preset</span>
            <select value={presets?.active ?? ""} onChange={(e) => void choosePreset(e.target.value)}>
              {(presets?.presets ?? []).map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
          </label>
          <button className="btn" onClick={() => setAiOpen(!aiOpen)}>
            {aiOpen ? "Close AI analyst" : "AI analyst"}
          </button>
          <button className="btn btn-primary" onClick={() => void scanNow()} disabled={progress?.scanning}>
            {progress?.scanning ? "Scanning…" : "Scan now"}
          </button>
        </div>
      </div>
      {message && (
        <p role="status" className="pending">
          {message}
        </p>
      )}

      {aiOpen && (
        <div className="panel">
          <AiAnalyst contextSignalId={null} onClose={() => setAiOpen(false)} />
        </div>
      )}

      <MarketOverview />
      <CoveragePanel data={coverage.data} error={coverage.error} at={coverage.at} />
      <SignalCards onOpen={setSelected} scan={progress} />
      <Opportunities lang="en" />

      <RecentSetups lang="en" />
      <SetupLists data={setups.data} error={setups.error} at={setups.at} />

      <section>
        <div className="flex flex-wrap items-end gap-3 mb-2">
          <div className="flex-1 basis-72">
            <h2>Setup board</h2>
            <p className="text-muted">Every analysed pair. A filled cell is a condition that is met. Closest setups first; select a row for the readings.</p>
          </div>
          <div className="filters">
            <select aria-label="Timeframe" value={tf} onChange={(e) => setTf(e.target.value)}>
              <option value="">All timeframes</option>
              <option value="15m">15m</option>
              <option value="1h">1h</option>
              <option value="4h">4h</option>
            </select>
            <select aria-label="Side" value={side} onChange={(e) => setSide(e.target.value)}>
              <option value="">Long and short</option>
              <option value="LONG">Long</option>
              <option value="SHORT">Short</option>
            </select>
            <input aria-label="Find a pair" placeholder="Find a pair" value={search} onChange={(e) => setSearch(e.target.value)} className="w-36" />
          </div>
        </div>
        {!board ? (
          <p className="text-muted">Loading…</p>
        ) : board.total === 0 ? (
          <p className="text-muted">No scan has finished yet. The first one takes about three minutes, because the candle history of every pair is read once.</p>
        ) : oldSince ? (
          <p className="text-muted max-w-[80ch]">
            {stopped ? "The scan failed. Choose Scan now to try again." : "The server sleeps when nobody has this page open, and it has just woken up. New results appear here when the first scan finishes, usually within a few minutes."} The last results are from {utc(oldSince)} UTC and are not shown, because they may no longer hold.
          </p>
        ) : (
          <Board rows={rows} expanded={expanded} onToggle={setExpanded} />
        )}
      </section>

      <RankedSignals onOpen={setSelected} />
    </div>
  );
}

const headline = (b: BoardResponse) =>
  b.ready > 0
    ? `${b.ready} of ${b.total} charts meet every condition`
    : b.bothPrimaries > 0
      ? `No full setup. SMC and Cipher B agree on ${b.bothPrimaries} of ${b.total} charts`
      : `No setup on ${b.total} charts`;

function ScanLine({ progress }: { progress: Progress | null }) {
  const [now, setNow] = useState(0);
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, []);
  if (!progress) return <p className="text-muted">Connecting to the scanner…</p>;
  if (progress.scanning) return <p className="text-muted">Scanning: {progress.completedTasks} of {progress.totalTasks} charts read.</p>;
  const left = progress.nextScanAt && now ? Math.max(0, Math.round((progress.nextScanAt - now) / 1000)) : null;
  return (
    <p className="text-muted">
      {progress.completedAt ? `Last scan finished ${new Date(progress.completedAt).toISOString().slice(11, 16)} UTC. ` : ""}
      {left !== null && `Next in ${Math.floor(left / 60)}:${String(left % 60).padStart(2, "0")}. `}
      {progress.failedTasks > 0 && (
        <span className="pending" title={progress.errorMessage ?? undefined}>
          {progress.failedTasks} charts could not be read.
        </span>
      )}
    </p>
  );
}

function Board({ rows, expanded, onToggle }: { rows: BoardRow[]; expanded: string | null; onToggle: (k: string | null) => void }) {
  const [limit, setLimit] = useState(40);
  if (!rows.length) return <p className="text-muted">No chart matches these filters.</p>;
  const groups = GATE_COLUMNS.reduce<Array<{ name: string; n: number }>>((a, c) => {
    if (a.at(-1)?.name === c.group) a.at(-1)!.n++;
    else a.push({ name: c.group, n: 1 });
    return a;
  }, []);
  return (
    <div className="panel overflow-x-auto" tabIndex={0}>
      <table className="grid-table board">
        <thead>
          <tr>
            <th colSpan={3} className="!border-b-0" />
            {groups.map((g) => (
              <th key={g.name} colSpan={g.n} className="group gap">
                {g.name}
              </th>
            ))}
            <th className="!border-b-0" />
          </tr>
          <tr>
            <th>Pair</th>
            <th>Side</th>
            <th className="num">Price</th>
            {GATE_COLUMNS.map((c, i) => (
              <th key={c.name} className={`gate ${startsGroup(i) ? "gap" : ""}`}>
                {c.label}
              </th>
            ))}
            <th className="num">Score</th>
          </tr>
        </thead>
        <tbody>
          {rows.slice(0, limit).map((r) => {
            const key = `${r.symbol}:${r.timeframe}`;
            const open = expanded === key;
            const toggle = () => onToggle(open ? null : key);
            return (
              <Fragment key={key}>
                <tr className="clickable" data-open={open || undefined} onClick={toggle}>
                  <td>
                    <button className="text-left" aria-expanded={open}>
                      <span className="font-semibold">{r.symbol.replace("USDT", "")}</span> <span className="text-muted">{r.timeframe}</span>
                      <span className="sr-only"> readings</span>
                    </button>
                  </td>
                  <td className={r.detail.direction === "LONG" ? "bull" : "bear"}>{r.detail.direction === "LONG" ? "▲ Long" : "▼ Short"}</td>
                  <td className="num">
                    <LivePrice symbol={r.symbol} fallback={r.detail.price} />
                  </td>
                  {GATE_COLUMNS.map((c, i) => {
                    const g = r.detail.gates.find((x) => x.name === c.name);
                    return (
                      <td key={c.name} className={`gate ${startsGroup(i) ? "gap" : ""}`}>
                        <span
                          role="img"
                          className={`cell ${g?.pass ? (r.detail.direction === "LONG" ? "long" : "short") : ""}`}
                          title={g ? `${g.name}: ${g.reason}` : undefined}
                          aria-label={`${c.name} ${g?.pass ? "met" : "not met"}`}
                        />
                      </td>
                    );
                  })}
                  <td className="num">{r.score}</td>
                </tr>
                {open && (
                  <tr>
                    <td colSpan={GATE_COLUMNS.length + 4} className="!whitespace-normal bg-[var(--panel-2)] !p-0">
                      <div className="pt-3 max-w-[900px]">
                        <GateList gates={r.detail.gates} direction={r.detail.direction} />
                        <p className="px-4 pb-4">
                          <Link className="link" href={`/analysis/${r.symbol}`}>
                            Open {r.symbol.replace("USDT", "")} charts
                          </Link>
                        </p>
                      </div>
                    </td>
                  </tr>
                )}
              </Fragment>
            );
          })}
        </tbody>
      </table>
      {rows.length > limit && (
        <div className="p-3">
          <button className="btn" onClick={() => setLimit(limit + 60)}>
            Show more ({rows.length - limit} left)
          </button>
        </div>
      )}
    </div>
  );
}
