"use client";

/** Every chart the scanner read, filtered and sorted by indicator reading. */
import { whileVisible } from "@/lib/visible";
import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { startPriceStream, stopPriceStream } from "@/lib/stream/priceStore";
import { FRAMES, NO_FILTERS, runScreen, SCREENS, sortRows, toCsv, toQuery, type Filters, type ScreenRow, type Sort, type SortKey, type WtLevels } from "@/lib/screener";
import type { BoardResponse } from "@/lib/types";
import { LivePrice, signed, tone } from "./ui";

const PAGE = 50;
const TRIGGER = { DIVERGENCE: "Divergence", DOT: "Dot", CROSS: "Cross" } as const;
const ago = (n: number) => (n === 0 ? "this candle" : `${n} ${n === 1 ? "candle" : "candles"} ago`);

export function ScreenerView({ initialFilters, initialSort }: { initialFilters: Filters; initialSort: Sort }) {
  const [board, setBoard] = useState<BoardResponse | null>(null);
  const [failed, setFailed] = useState(false);
  const [filters, setFilters] = useState(initialFilters);
  const [sort, setSort] = useState(initialSort);
  const [limit, setLimit] = useState(PAGE);

  useEffect(() => {
    startPriceStream();
    let alive = true;
    const load = async () => {
      try {
        const res = await fetch("/api/v3/board?limit=450", { cache: "no-store" });
        if (!res.ok) throw new Error();
        const body = (await res.json()) as BoardResponse;
        if (alive) {
          setBoard(body);
          setFailed(false);
        }
      } catch {
        if (alive) setFailed(true);
      }
    };
    const end = whileVisible(() => {
      void load();
      const t = setInterval(() => void load(), 30_000);
      return () => clearInterval(t);
    });
    return () => {
      alive = false;
      end();
      stopPriceStream();
    };
  }, []);

  // The address always describes what is on screen, so a screen can be bookmarked or shared.
  useEffect(() => {
    const q = toQuery(filters, sort);
    window.history.replaceState(null, "", q ? `?${q}` : window.location.pathname);
  }, [filters, sort]);

  const readable = useMemo(() => (board?.rows ?? []).filter((r): r is ScreenRow => Boolean(r.detail.reading)), [board]);
  const result = useMemo(() => (board ? runScreen(readable, filters, board.wtLevels) : null), [readable, filters, board]);
  const rows = useMemo(() => (result ? sortRows(result.rows, sort) : []), [result, sort]);

  const set = (patch: Partial<Filters>) => {
    setFilters((f) => ({ ...f, ...patch }));
    setLimit(PAGE);
  };
  const sortBy = (key: SortKey) => setSort((s) => ({ key, dir: s.key === key ? (s.dir === 1 ? -1 : 1) : key === "pair" ? 1 : -1 }));
  const narrowed = toQuery({ ...filters, screen: "all" }, { key: "score", dir: -1 }) !== "";
  const screen = SCREENS.find((s) => s.id === filters.screen) ?? SCREENS[0];
  const checked = readable.length ? Math.max(...readable.map((r) => new Date(r.checkedAt).getTime())) : null;

  const download = () => {
    const url = URL.createObjectURL(new Blob([toCsv(rows)], { type: "text/csv" }));
    const a = document.createElement("a");
    a.href = url;
    a.download = `screener-${filters.screen}-${new Date().toISOString().slice(0, 16).replace(/[:T]/g, "-")}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <div className="page space-y-5">
      <div className="flex flex-wrap items-end gap-x-6 gap-y-3">
        <div className="min-w-0 flex-1 basis-80">
          <h1>Screener</h1>
          <p className="text-muted max-w-[80ch]">
            Find charts by indicator reading, on closed candles. A match is a chart to look at, not a trade: see the{" "}
            <Link href="/backtest" className="text-[var(--accent)] hover:underline">
              backtest
            </Link>{" "}
            for how the full strategy has done.
          </p>
        </div>
        <button className="btn" onClick={download} disabled={!rows.length}>
          Download CSV
        </button>
      </div>

      {failed && (
        <p role="alert" className="bear">
          The latest scan could not be loaded. Check that the server is running; this page keeps trying.
        </p>
      )}

      {!board || !result ? (
        !failed && <p className="text-muted">Loading…</p>
      ) : !readable.length ? (
        <p className="text-muted">
          No readings yet. They appear after the next scan, which runs every 5 minutes; to start one now, choose Scan now on{" "}
          <Link href="/" className="text-[var(--accent)] hover:underline">
            Setups
          </Link>
          .
        </p>
      ) : (
        <>
          <div>
            <div className="flex flex-wrap gap-2" role="group" aria-label="Quick screens">
              {SCREENS.map((s) => (
                <button key={s.id} className="btn screen" aria-pressed={filters.screen === s.id} title={s.hint} onClick={() => set({ screen: s.id })}>
                  {s.label} <span className="num">{result.counts[s.id]}</span>
                </button>
              ))}
            </div>
            <p className="text-muted mt-2">{screen.hint}</p>
          </div>

          <div className="flex flex-wrap items-end gap-3">
            <Pick label="Timeframe" value={filters.tf} onChange={(tf) => set({ tf })} options={[["", "All"], ["15m", "15m"], ["1h", "1h"], ["4h", "4h"]]} />
            <Pick label="Trend" value={filters.trend} onChange={(trend) => set({ trend })} options={[["", "Any"], ["BULLISH", "Up"], ["BEARISH", "Down"]]} />
            <Pick label="EMA200" value={filters.ema} onChange={(ema) => set({ ema })} options={[["", "Any"], ["above", "Price above"], ["below", "Price below"]]} />
            <Pick label="MACD" value={filters.macd} onChange={(macd) => set({ macd })} options={[["", "Any"], ["up", "Above signal"], ["down", "Below signal"]]} />
            <Pick label="ASI(10)" value={filters.asi} onChange={(asi) => set({ asi })} options={[["", "Any"], ["up", "Above average"], ["down", "Below average"]]} />
            <Pick
              label="ATR(14)"
              value={String(filters.minAtr)}
              onChange={(v) => set({ minAtr: Number(v) })}
              options={withCurrent([["0", "Any"], ["0.5", "0.5% or more"], ["1", "1% or more"], ["2", "2% or more"], ["4", "4% or more"]], filters.minAtr, "% or more")}
            />
            <Pick
              label="24h turnover"
              value={String(filters.minTurnover)}
              onChange={(v) => set({ minTurnover: Number(v) })}
              options={withCurrent([["0", "Any"], ["10", "10M or more"], ["50", "50M or more"], ["200", "200M or more"], ["1000", "1000M or more"]], filters.minTurnover, "M or more")}
            />
            <label className="grid gap-1">
              <span className="text-[13px] text-muted">Pair</span>
              <input value={filters.find} placeholder="BTC" onChange={(e) => set({ find: e.target.value })} className="w-28" />
            </label>
            {narrowed && (
              <button className="btn" onClick={() => set({ ...NO_FILTERS, screen: filters.screen })}>
                Clear filters
              </button>
            )}
          </div>

          <p role="status" className="text-muted">
            {rows.length} of {readable.length} charts{checked ? `, read ${new Date(checked).toISOString().slice(11, 16)} UTC` : ""}
          </p>

          {rows.length ? (
            <>
              <Table rows={rows.slice(0, limit)} levels={board.wtLevels} sort={sort} onSort={sortBy} />
              {rows.length > limit && (
                <button className="btn" onClick={() => setLimit(limit + PAGE)}>
                  Show more ({rows.length - limit} left)
                </button>
              )}
            </>
          ) : (
            <p className="panel p-5 text-muted">
              {narrowed ? "No chart matches. Clear the filters or choose another screen." : "No chart matches this screen right now. It is checked again after every scan."}
            </p>
          )}
        </>
      )}
    </div>
  );
}

/** Keeps a value that came from a link selectable even when it is not one of the usual choices. */
function withCurrent(options: Array<[string, string]>, value: number, unit: string): Array<[string, string]> {
  return options.some(([v]) => v === String(value)) ? options : [...options, [String(value), `${value}${unit}`]];
}

function Pick<T extends string>({ label, value, options, onChange }: { label: string; value: T; options: Array<[T, string]>; onChange: (v: T) => void }) {
  return (
    <label className="grid gap-1">
      <span className="text-[13px] text-muted">{label}</span>
      <select value={value} onChange={(e) => onChange(e.target.value as T)}>
        {options.map(([v, text]) => (
          <option key={v} value={v}>
            {text}
          </option>
        ))}
      </select>
    </label>
  );
}

function Table({ rows, levels, sort, onSort }: { rows: ScreenRow[]; levels: WtLevels; sort: Sort; onSort: (k: SortKey) => void }) {
  const head = (key: SortKey, label: string, cls = "") => (
    <th className={cls} aria-sort={sort.key === key ? (sort.dir === 1 ? "ascending" : "descending") : "none"}>
      <button className="sort" onClick={() => onSort(key)}>
        {label}
        <span aria-hidden="true">{sort.key === key ? (sort.dir === 1 ? "↑" : "↓") : ""}</span>
      </button>
    </th>
  );
  return (
    <div className="panel overflow-x-auto">
      <table className="grid-table screener">
        <thead>
          <tr>
            {head("pair", "Pair")}
            <th className="num">Price</th>
            {head("change", "24h", "num")}
            {head("turnover", "Turnover", "num")}
            <th title="Which way most of the five indicators lean on each timeframe">1D 4H 1H 15M</th>
            <th>Ultimate SMC</th>
            {head("wt", "Cipher B WaveTrend")}
            {head("ema", "To EMA200", "num")}
            <th>MACD</th>
            <th>ASI(10)</th>
            {head("atr", "ATR(14)", "num")}
            {head("score", "Setup score", "num")}
            <th aria-label="Full setup" />
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => {
            const x = r.detail.reading;
            const name = r.symbol.replace(/USDT$/, "");
            return (
              <tr key={`${r.symbol}:${r.timeframe}`}>
                <td>
                  <Link href={`/analysis/${r.symbol}`} className="font-semibold hover:underline" title={`Open ${name} charts`}>
                    {name}
                  </Link>{" "}
                  <span className="text-muted">{r.timeframe}</span>
                </td>
                <td className="num">
                  <LivePrice symbol={r.symbol} fallback={r.detail.price} />
                </td>
                <td className={`num ${tone(r.change24h)}`}>{signed(r.change24h, 2, "%")}</td>
                <td className="num">{turnover(r.turnover24h)}</td>
                <td>
                  <Frames frames={x.frames} />
                </td>
                <td>
                  <Smc reading={x.smc} />
                </td>
                <td>
                  <WaveTrend wt={x.wt} cipher={x.cipher} levels={levels} />
                </td>
                <td className={`num ${tone(x.ema.distancePct)}`} title={x.ema.distancePct === null ? "Not enough candles yet" : undefined}>
                  {signed(x.ema.distancePct, 2, "%")}
                </td>
                <td>
                  <Lean v={x.macd} up="Above" down="Below" />
                </td>
                <td>
                  <Lean v={x.asi} up="Above" down="Below" />
                </td>
                <td className="num">{x.atrPct === null ? "–" : `${x.atrPct.toFixed(2)}%`}</td>
                <td className="num">
                  <span className={r.detail.direction === "LONG" ? "bull" : "bear"}>{r.detail.direction === "LONG" ? "▲ Long" : "▼ Short"}</span> <span className="inline-block w-7">{r.score}</span>
                </td>
                <td>{r.detail.setup && <span className="badge">Full setup</span>}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

const turnover = (v: number) => (v >= 1e9 ? `${(v / 1e9).toFixed(2)}B` : v >= 1e6 ? `${(v / 1e6).toFixed(1)}M` : `${(v / 1e3).toFixed(0)}K`);

function Lean({ v, up, down }: { v: number; up: string; down: string }) {
  return v === 0 ? <span className="text-muted">–</span> : <span className={v > 0 ? "bull" : "bear"}>{v > 0 ? `▲ ${up}` : `▼ ${down}`}</span>;
}

function Frames({ frames }: { frames: ScreenRow["detail"]["reading"]["frames"] }) {
  const word = (d?: string) => (d === "BULLISH" ? "up" : d === "BEARISH" ? "down" : d ? "mixed" : "no data");
  const text = FRAMES.map((t) => `${t.toUpperCase()} ${word(frames[t])}`).join(", ");
  return (
    <span role="img" aria-label={text} title={text} className="flex gap-1">
      {FRAMES.map((t) => (
        <span key={t} className={`frame ${word(frames[t])}`}>
          {frames[t] === "BULLISH" ? "▲" : frames[t] === "BEARISH" ? "▼" : ""}
        </span>
      ))}
    </span>
  );
}

function Smc({ reading }: { reading: ScreenRow["detail"]["reading"]["smc"] }) {
  const { structure, signal } = reading;
  const [side, kind] = structure?.split(" ") ?? [];
  return (
    <span className="flex items-center gap-2">
      {structure ? (
        <span className={side === "BULL" ? "bull" : "bear"}>
          {side === "BULL" ? "▲" : "▼"} {kind}
        </span>
      ) : (
        <span className="text-muted">–</span>
      )}
      {signal && (
        <span className={`badge ${signal.side === "LONG" ? "badge-bull" : "badge-bear"}`} title={`Signal ${ago(signal.age)}`}>
          {signal.side === "LONG" ? "Buy" : "Sell"}
        </span>
      )}
    </span>
  );
}

/** WT1 on its -100 to 100 scale, with the overbought and oversold zones marked. */
function WaveTrend({ wt, cipher, levels }: { wt: { wt1: number | null; wt2: number | null }; cipher: ScreenRow["detail"]["reading"]["cipher"]; levels: WtLevels }) {
  if (wt.wt1 === null || wt.wt2 === null) return <span className="text-muted">–</span>;
  const at = (v: number) => (Math.max(-100, Math.min(100, v)) + 100) / 2;
  const rising = wt.wt1 >= wt.wt2;
  const zone = wt.wt1 >= levels.overbought ? "overbought" : wt.wt1 <= levels.oversold ? "oversold" : "between the zones";
  return (
    <span className="flex items-center gap-2" title={`WT1 ${wt.wt1.toFixed(1)}, WT2 ${wt.wt2.toFixed(1)}: ${zone}${cipher ? `. ${TRIGGER[cipher.trigger]} ${cipher.side === "LONG" ? "up" : "down"} ${ago(cipher.age)}` : ""}`}>
      <span className="wt" aria-hidden="true">
        <span className="wt-zone left-0" style={{ width: `${at(levels.oversold)}%` }} />
        <span className="wt-zone right-0" style={{ width: `${100 - at(levels.overbought)}%` }} />
        <span className="wt-mid" />
        <span className={`wt-dot ${rising ? "up" : "down"}`} style={{ left: `${at(wt.wt1)}%` }} />
      </span>
      <span className="num w-8">{signed(wt.wt1, 0)}</span>
      {cipher && (
        <span className={cipher.side === "LONG" ? "bull" : "bear"}>
          {cipher.side === "LONG" ? "▲" : "▼"} {TRIGGER[cipher.trigger]}
        </span>
      )}
    </span>
  );
}
