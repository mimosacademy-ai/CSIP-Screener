"use client";

/**
 * Setups page. Open signals on top, then the board: every pair and timeframe
 * with one cell per condition, so it is plain what each setup still lacks.
 */
import { Fragment, useCallback, useEffect, useMemo, useState } from "react";
import dynamic from "next/dynamic";
import Link from "next/link";
import { startPriceStream, stopPriceStream } from "@/lib/stream/priceStore";
import type { BoardResponse, BoardRow } from "@/lib/types";
import { BtcBadge, GateList, LivePrice, price, Side, signed, StatusBadge, tone } from "./ui";

const SignalDetail = dynamic(() => import("./SignalDetail").then((m) => m.SignalDetail), {
  ssr: false,
  loading: () => <p className="text-muted">Loading the signal…</p>,
});
const AiAnalyst = dynamic(() => import("./AiAnalyst").then((m) => m.AiAnalyst), { ssr: false });

type OpenSignal = {
  signalId: string;
  symbol: string;
  timeframe: string;
  direction: "LONG" | "SHORT";
  score: number;
  entryStatus: string;
  btcAlignment: string | null;
  entryValidityReason: string;
  entryDistancePct: number | null;
  openR: number | null;
  entryPrice: number | null;
  entryZoneLow: number;
  entryZoneHigh: number;
  stopLoss: number;
  tp1: number;
  tp2: number;
  tp3: number;
  trailDistance: number | null;
  stopNow: number;
  netRr: number | null;
  livePrice: number | null;
  historicalWinRate: number | null;
  historicalSampleSize: number | null;
};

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
  ts: number;
};

type Presets = { active: string; presets: Array<{ id: string; name: string }> };

const GATE_COLUMNS: Array<{ name: string; label: string; group: string }> = [
  { name: "Ultimate SMC", label: "SMC", group: "Signals" },
  { name: "VuManChu Cipher B", label: "Cipher B", group: "Signals" },
  { name: "EMA200", label: "EMA200", group: "Confirmation" },
  { name: "MACD", label: "MACD", group: "Confirmation" },
  { name: "ASI(10)", label: "ASI(10)", group: "Confirmation" },
  { name: "ATR(14)", label: "ATR(14)", group: "Confirmation" },
  { name: "Higher timeframes", label: "Higher TF", group: "Trade checks" },
  { name: "Stop distance", label: "Stop", group: "Trade checks" },
  { name: "Reward after costs", label: "Reward", group: "Trade checks" },
  { name: "Minimum score", label: "Score", group: "Trade checks" },
];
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
  const [signals, setSignals] = useState<OpenSignal[] | null>(null);
  const [board, setBoard] = useState<BoardResponse | null>(null);
  const [progress, setProgress] = useState<Progress | null>(null);
  const [presets, setPresets] = useState<Presets | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [aiOpen, setAiOpen] = useState(false);
  const [tf, setTf] = useState("");
  const [side, setSide] = useState("");
  const [search, setSearch] = useState("");
  const [expanded, setExpanded] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);

  const loadSignals = useCallback(async () => {
    const r = await getJson<{ rows: OpenSignal[] }>("/api/v3/signals");
    if (r) setSignals(r.rows);
  }, []);
  const loadBoard = useCallback(async () => {
    const r = await getJson<BoardResponse>("/api/v3/board?limit=450");
    if (r) setBoard(r);
  }, []);

  useEffect(() => {
    startPriceStream();
    void (async () => {
      const [, , p] = await Promise.all([loadSignals(), loadBoard(), getJson<Presets>("/api/presets")]);
      if (p) setPresets(p);
    })();
    const t = setInterval(() => void loadSignals(), 15_000);
    const es = new EventSource("/api/stream/progress");
    es.addEventListener("progress", (ev) => setProgress(JSON.parse((ev as MessageEvent).data) as Progress));
    return () => {
      clearInterval(t);
      es.close();
      stopPriceStream();
    };
  }, [loadSignals, loadBoard]);

  // A finished scan is the only thing that changes the board.
  const finished = progress && !progress.scanning ? progress.jobId : null;
  useEffect(() => {
    if (finished === null) return;
    const t = setTimeout(() => {
      void loadBoard();
      void loadSignals();
    }, 0);
    return () => clearTimeout(t);
  }, [finished, loadBoard, loadSignals]);

  const rows = useMemo(
    () =>
      (board?.rows ?? []).filter(
        (r) => (!tf || r.timeframe === tf) && (!side || r.detail.direction === side) && (!search || r.symbol.includes(search.toUpperCase())),
      ),
    [board, tf, side, search],
  );

  const held = (board?.rows ?? []).filter((r) => r.entryStatus === "SIDE_FULL");

  const scanNow = async () => {
    setMessage("Scan started.");
    const res = await fetch("/api/schedule", { method: "POST" });
    const j = (await res.json()) as { accepted?: boolean; reason?: string | null };
    setMessage(j.accepted ? null : `Scan did not run: ${j.reason ?? "unknown reason"}`);
    await Promise.all([loadBoard(), loadSignals()]);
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
        <SignalDetail signalId={selected} onBack={() => setSelected(null)} />
      </div>
    );
  }

  return (
    <div className="page space-y-8">
      <div className="flex flex-wrap items-end gap-x-6 gap-y-3">
        <div className="min-w-0 flex-1 basis-80">
          <h1>{board ? headline(board) : "Setups"}</h1>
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
        <p role="status" className="pending !mt-3">
          {message}
        </p>
      )}

      {aiOpen && (
        <div className="panel">
          <AiAnalyst contextSignalId={null} onClose={() => setAiOpen(false)} />
        </div>
      )}

      <section>
        <h2 className="mb-2">Open signals</h2>
        {held.length > 0 && (
          <p className="text-muted mb-2 max-w-[80ch]">
            Not opened, because the limit of signals in one direction was reached: {held.map((r) => `${r.symbol.replace("USDT", "")} ${r.timeframe} ${r.detail.direction.toLowerCase()}`).join(", ")}. Change the limit in Settings.
          </p>
        )}
        {signals === null ? (
          <p className="text-muted">Loading…</p>
        ) : signals.length === 0 ? (
          <p className="text-muted">None right now. A signal opens only when every condition on the board is met on a closed candle.</p>
        ) : (
          <div className="panel overflow-x-auto">
            <table className="grid-table">
              <thead>
                <tr>
                  <th>Pair</th>
                  <th>Side</th>
                  <th>Bitcoin</th>
                  <th>Status</th>
                  <th className="num">Price</th>
                  <th className="num">Entry zone</th>
                  <th className="num">Stop</th>
                  <th className="num">TP1</th>
                  <th className="num">TP2</th>
                  <th className="num">TP3</th>
                  <th className="num">Open result</th>
                  <th className="num">Net reward</th>
                  <th className="num">Score</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {signals.map((s) => (
                  <tr key={s.signalId} className="clickable" onClick={() => setSelected(s.signalId)}>
                    <td>
                      <span className="font-semibold">{s.symbol.replace("USDT", "")}</span> <span className="text-muted">{s.timeframe}</span>
                    </td>
                    <td>
                      <Side d={s.direction} />
                    </td>
                    <td>{s.btcAlignment ? <BtcBadge v={s.btcAlignment} /> : <span className="text-muted">–</span>}</td>
                    <td>
                      <StatusBadge status={s.entryStatus} title={s.entryValidityReason} />
                    </td>
                    <td className="num">
                      <LivePrice symbol={s.symbol} fallback={s.livePrice} />
                    </td>
                    <td className="num">{s.entryPrice ? `Filled ${price(s.entryPrice)}` : `${price(s.entryZoneLow)} to ${price(s.entryZoneHigh)}`}</td>
                    <td className="num" title={s.stopNow === s.stopLoss ? undefined : `Started at ${price(s.stopLoss)}`}>{price(s.stopNow)}</td>
                    <td className="num">{price(s.tp1)}</td>
                    {s.trailDistance ? (
                      <td className="num text-muted" colSpan={2} title="Half closes at TP1. The stop of the other half then follows the best price at this distance.">
                        Trails by {price(s.trailDistance)}
                      </td>
                    ) : (
                      <>
                        <td className="num">{price(s.tp2)}</td>
                        <td className="num">{price(s.tp3)}</td>
                      </>
                    )}
                    <td className={`num ${tone(s.openR)}`}>{s.entryPrice ? signed(s.openR, 2, "R") : "–"}</td>
                    <td className="num">{s.netRr === null ? "–" : `${s.netRr.toFixed(2)}R`}</td>
                    <td className="num">{s.score}</td>
                    <td className="num">
                      <button
                        className="text-[var(--accent)] hover:underline"
                        onClick={(e) => {
                          e.stopPropagation();
                          setSelected(s.signalId);
                        }}
                      >
                        Open chart
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <section>
        <div className="flex flex-wrap items-end gap-3 mb-2">
          <div className="flex-1 basis-72">
            <h2>Setup board</h2>
            <p className="text-muted">A filled cell is a condition that is met. Closest setups first; select a row for the readings.</p>
          </div>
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
        {!board ? (
          <p className="text-muted">Loading…</p>
        ) : board.total === 0 ? (
          <p className="text-muted">No scan has finished yet. The first one takes about 20 seconds; choose Scan now to start it.</p>
        ) : (
          <Board rows={rows} expanded={expanded} onToggle={setExpanded} />
        )}
      </section>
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
    <div className="panel overflow-x-auto">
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
                <tr className="clickable" aria-expanded={open} onClick={toggle}>
                  <td>
                    <button className="text-left" aria-label={`${r.symbol} ${r.timeframe}, ${open ? "hide" : "show"} readings`}>
                      <span className="font-semibold">{r.symbol.replace("USDT", "")}</span> <span className="text-muted">{r.timeframe}</span>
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
                        <p className="px-3.5 pb-4">
                          <Link className="text-[var(--accent)] hover:underline" href={`/analysis/${r.symbol}`}>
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
