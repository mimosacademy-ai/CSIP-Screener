"use client";

/** Every published signal as a card, best score first, moving with the live price. */
import { useEffect, useMemo, useState } from "react";
import { type CardState, cardState, decimalsOf, distancePct, exact, FRAME, LIFECYCLE, lifecycleOf, STRENGTH } from "@/lib/card";
import { evidenceEn } from "@/lib/evidence";
import type { RankedRow } from "@/lib/queries";
import { type StreamMeta, stateAt, usePrices, useStreamMeta } from "@/lib/stream/priceStore";
import { exchangeName, sourceLabel } from "@/lib/stream/status";
import { useApi } from "@/lib/useApi";
import type { RankedResponse } from "./DecisionCard";
import { PriceRail } from "./PriceRail";
import { ago, FeedBadge, signed, words } from "./ui";

/** The same limit the server uses to call a price live. */
const LIVE_MS = 60_000;
/** Open signals are followed every fifteen seconds; the server allows the same. */
const CAUGHT_UP_MS = 5 * 60_000;
/** Checks of the data and the trade, which are not readings of an indicator. */
const NOT_INDICATORS = ["Data", "Stop distance", "Reward after costs", "Minimum score"];
/** Cards drawn at once. The button below them shows the rest. */
const SHOWN = 24;
const STATUS_TONE: Record<string, string> = { "WAITING FOR ENTRY": "pending", ACTIVE: "bull", "TARGET HIT": "bull", "STOP LOSS HIT": "bear", INVALIDATED: "bear" };

const time = (v: number | string | null) => (v === null ? "–" : new Date(v).toLocaleString("en-GB", { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit", second: "2-digit", timeZoneName: "short" }));

type Quote = { price: number | null; at: number | null; live: boolean };
type Shown = { row: RankedRow; quote: Quote; state: CardState };
type Scan = { scanning: boolean; status: string; completedAt: string | null } | null;

export function SignalCards({ onOpen, scan }: { onOpen: (r: { signalId: string; published: boolean }) => void; scan: Scan }) {
  const { data, error, at, reload } = useApi<RankedResponse>("/api/ranked?status=RECENT", 15_000);
  const [f, setF] = useState({ pair: "", tf: "", side: "", quality: "", status: "OPEN", age: "" });
  const [all, setAll] = useState(false);
  // The server's clock and the browser's differ, so the first render must not show either.
  const [now, setNow] = useState(0);
  const meta = useStreamMeta();
  const prices = usePrices();
  useEffect(() => {
    const tick = () => setNow(Date.now());
    const first = setTimeout(tick, 0);
    const t = setInterval(tick, 1000);
    return () => {
      clearTimeout(first);
      clearInterval(t);
    };
  }, []);
  // A finished scan may have published a signal; it should not wait for the next reading.
  const finished = scan && !scan.scanning ? scan.completedAt : null;
  useEffect(() => {
    if (!finished) return;
    const t = setTimeout(() => void reload(), 0);
    return () => clearTimeout(t);
  }, [finished, reload]);

  const feed = stateAt(meta, now);
  const cards = useMemo(
    () =>
      (data?.rows ?? [])
        .filter((r) => r.published)
        .map((row): Shown => {
          const quote = quoteOf(row, prices.get(row.symbol), at, now);
          // After the server slept a signal is behind until its missed candles are read. Until then the live price proves nothing.
          const followed = row.checkedAt !== null && at - Date.parse(row.checkedAt) < CAUGHT_UP_MS;
          return { row, quote, state: cardState(row, quote.live && followed ? quote.price : null, now) };
        })
        .sort((a, b) => b.row.score - a.row.score || a.row.ageMs - b.row.ageMs),
    [data, prices, at, now],
  );
  const open = cards.filter((c) => c.state.open).length;
  const rows = cards.filter(
    ({ row, state }) =>
      (!f.pair || row.symbol.includes(f.pair.trim().toUpperCase())) &&
      (!f.tf || row.timeframe === f.tf) &&
      (!f.side || row.direction === f.side) &&
      row.score >= Number(f.quality) &&
      (!f.age || now - Date.parse(row.at) <= Number(f.age) * 3_600_000) &&
      (f.status === "ALL" || (f.status === "OPEN" ? state.open : lifecycleOf(row.entryStatus, state) === f.status)),
  );
  const narrowed = Boolean(f.pair || f.tf || f.side || f.quality || f.age || f.status !== "OPEN");
  const pick = (key: keyof typeof f, label: string, options: Array<readonly [string, string]>) => (
    <select aria-label={label} value={f[key]} onChange={(e) => setF({ ...f, [key]: e.target.value })}>
      {options.map(([v, t]) => (
        <option key={v} value={v}>
          {t}
        </option>
      ))}
    </select>
  );

  return (
    <section aria-label="Confirmed signals">
      <SourceLine meta={meta} now={now} />
      <div className="flex flex-wrap items-end gap-2 mb-3 mt-4">
        <div className="flex-1 basis-72">
          <h2>Confirmed signals{open > 0 && <span className="text-muted font-normal"> {open} open</span>}</h2>
          <p className="text-muted">Every condition held on a closed candle and the panel approved it. Highest score first.{narrowed && cards.length > rows.length ? ` ${cards.length - rows.length} hidden by the filters.` : ""}</p>
        </div>
        <div className="filters">
          <input aria-label="Trading pair" placeholder="Trading pair" value={f.pair} onChange={(e) => setF({ ...f, pair: e.target.value })} className="w-32" />
          {pick("tf", "Timeframe", [["", "All timeframes"], ["15m", "M15"], ["1h", "H1"], ["4h", "H4"]])}
          {pick("side", "Direction", [["", "Long and short"], ["LONG", "Long"], ["SHORT", "Short"]])}
          {pick("quality", "Signal quality", [["", "Any quality"], ["70", "70 and above"], ["80", "80 and above"], ["90", "90 and above"]])}
          {pick("status", "Signal status", [["OPEN", "Open signals"], ["ALL", "Open and last 24 hours"], ...LIFECYCLE.map((s) => [s, words(s)] as const)])}
          {pick("age", "Signal age", [["", "Any age"], ["1", "Last hour"], ["4", "Last 4 hours"], ["12", "Last 12 hours"]])}
        </div>
      </div>
      {!data ? (
        <p className="text-muted">{error ? `Signals could not be read. ${error}` : "Loading signals…"}</p>
      ) : (
        <>
          {error && (
            <p role="status" className="pending mb-3">
              Signals could not be read again since {time(at)}. {error}
            </p>
          )}
          {rows.length === 0 ? (
            <div className="panel p-4">
              <p>{narrowed && cards.length > 0 ? "No signal matches these filters." : emptyText(feed, data.freshness.stale, scan)}</p>
              {!narrowed && cards.length > 0 && (
                <button className="btn mt-3" onClick={() => setF({ ...f, status: "ALL" })}>
                  Show {cards.length} that ended in the last 24 hours
                </button>
              )}
            </div>
          ) : (
            <div className="signal-cards">
              {rows.slice(0, all ? undefined : SHOWN).map((c) => (
                <SignalCard key={c.row.signalId} {...c} now={now} meta={meta} onOpen={() => onOpen(c.row)} />
              ))}
            </div>
          )}
          {rows.length > SHOWN && !all && (
            <button className="btn mt-3" onClick={() => setAll(true)}>
              Show {rows.length - SHOWN} more
            </button>
          )}
        </>
      )}
    </section>
  );
}

/** "Market scanning is active" is said only when it is. */
function emptyText(feed: string, stale: boolean, scan: Scan): string {
  const none = "No valid trading signals detected.";
  if (scan?.scanning) return `${none} Market scanning is active.`;
  if (scan?.status === "FAILED") return `${none} The last scan failed, so the market is not being checked.`;
  if (stale || (feed !== "LIVE" && feed !== "BACKUP ACTIVE")) return `${none} Market data is not current, so new signals cannot be found until it returns.`;
  return `${none} Market scanning is active.`;
}

/** The live price of the signal's own exchange, or else the one that came with the reading while it is young enough. */
function quoteOf(r: RankedRow, p: { price: number; updatedAt: number; provider: string; stale: boolean } | undefined, readAt: number, now: number): Quote {
  if (p && p.provider === r.exchange) return { price: p.price, at: p.updatedAt, live: !p.stale };
  if (r.price === null || r.priceAgeMs === null) return { price: null, at: null, live: false };
  const at = readAt - r.priceAgeMs;
  return { price: r.price, at, live: now - at <= LIVE_MS };
}

function SourceLine({ meta, now }: { meta: StreamMeta; now: number }) {
  const state = stateAt(meta, now);
  const known = meta.primary !== null;
  const t = meta.trouble;
  return (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-1 mb-6" role="status">
      <strong className="font-semibold">{known ? sourceLabel(meta.provider, meta.failover) : "Connecting to market data"}</strong>
      <FeedBadge state={state} />
      <span className="text-muted">{meta.lastMessageAt ? `Last market update ${ago(now - meta.lastMessageAt)} ago` : "No price received yet"}</span>
      {known && t && (
        <span className="text-muted basis-full" title={t.detail}>
          {t.upSince
            ? `${exchangeName(t.exchange)} answers again and takes over once it has stayed up for a while.`
            : t.retryAt
              ? `${exchangeName(t.exchange)} refuses requests from this server's address until ${time(t.retryAt)}. It is asked again after that and takes over by itself.`
              : /HTTP (403|451)/.test(t.detail)
                ? `${exchangeName(t.exchange)} does not serve this server's location. It is checked every minute and takes over by itself.`
                : `${exchangeName(t.exchange)} cannot be reached. It is checked every minute and takes over by itself.`}
        </span>
      )}
    </div>
  );
}

function SignalCard({ row: r, quote, state, now, meta, onOpen }: Shown & { now: number; meta: StreamMeta; onOpen: () => void }) {
  const long = r.direction === "LONG";
  const d = decimalsOf([r.entry, r.zoneLow, r.zoneHigh, r.firstStop, r.tp1, r.tp2, r.tp3]);
  const away = distancePct(quote.price, r.entry);
  const readings = r.indicators.filter((i) => !NOT_INDICATORS.includes(i.name));
  const met = readings.filter((i) => i.pass);
  const left = r.expiresAt ? Date.parse(r.expiresAt) - now : 0;
  const label = lifecycleOf(r.entryStatus, state);
  const waiting = label === "WAITING FOR ENTRY" || state.enter;
  // The page's own state describes the exchange in use, which may not be this signal's.
  const feed = !quote.live ? (stateAt(meta, now) === "RECONNECTING" ? "RECONNECTING" : quote.at === null ? "DISCONNECTED" : "STALE DATA") : r.exchange === meta.primary || !meta.failover ? "LIVE" : "BACKUP ACTIVE";
  return (
    <article className={`signal-card ${long ? "long" : "short"} ${state.open ? "" : "ended"}`} aria-label={`${r.symbol} ${r.direction} ${FRAME[r.timeframe] ?? r.timeframe}, ${label}`}>
      <header className="flex items-start justify-between gap-3">
        <div>
          <h3>{r.symbol}</h3>
          <p className="text-note text-muted">USDT Perpetual Futures, {exchangeName(r.exchange)}</p>
        </div>
        <div className="flex items-center gap-2">
          <span className="badge badge-neutral">{FRAME[r.timeframe] ?? r.timeframe}</span>
          <span className={`side ${long ? "long" : "short"}`}>{long ? "▲ Long" : "▼ Short"}</span>
        </div>
      </header>

      <div>
        <span className={`badge badge-${STATUS_TONE[label] ?? "neutral"} font-semibold`}>{words(label)}</span>
        <p className="text-note text-muted mt-1">
          {state.note}
          {waiting && left > 0 && ` Entry window closes in ${ago(left)}.`}
        </p>
      </div>

      {r.overLimit && <p className="text-note text-muted">The practice account was full, so no paper position follows this signal.</p>}

      <p className="unproven">{evidenceEn(r.timeframe, r.strategyVersion)}</p>

      <div className="flex items-center gap-3">
        <span className="score">{r.score}</span>
        <div className="flex-1">
          <p>
            Quality {r.score}/100, rating {r.rating === "NONE" ? "below B" : r.rating}, {STRENGTH[r.rating] ?? "unrated"}
          </p>
          <div className="meter" role="img" aria-label={`Signal quality ${r.score} of 100`}>
            <span style={{ transform: `scaleX(${Math.min(100, Math.max(0, r.score)) / 100})` }} />
          </div>
        </div>
      </div>
      {readings.length > 0 && (
        <p className="text-note text-muted">
          Confluence: {met.length} of {readings.length} agree ({met.map((i) => i.name).join(", ")})
          {r.consensus ? `. Panel: ${r.consensus.for.length} for, ${r.consensus.against.length} against` : ""}.
        </p>
      )}

      <PriceRail stop={r.firstStop} zoneLow={r.zoneLow} zoneHigh={r.zoneHigh} tp1={r.tp1} price={quote.price} live={quote.live} names={{ stop: "Stop", entry: "Entry zone", target: "TP1" }} />
      <dl className="levels">
        <Level k="Trigger price" v={exact(r.entry, d)} note={r.zoneLow === null ? undefined : `zone ${exact(r.zoneLow, d)} to ${exact(r.zoneHigh, d)}`} strong />
        <Level k="Current price" v={exact(quote.price, d)} note={quote.price === null ? "no price" : quote.live ? undefined : "out of date"} cls={quote.live ? "" : "text-muted"} strong />
        <Level k="Distance to trigger" v={signed(away, 2, "%")} note={away === null || !quote.live ? undefined : away === 0 ? "at the trigger" : `price is ${away > 0 ? "above" : "below"} the trigger`} />
        <Level k="Stop loss" v={exact(r.firstStop, d)} note={r.stop !== null && r.stop !== r.firstStop ? `now ${exact(r.stop, d)}` : undefined} cls="bear" strong />
        {[r.tp1, r.tp2, r.tp3].map((tp, i) =>
          tp === null ? null : <Level key={i} k={`TP${i + 1}`} v={exact(tp, d)} note={r.rr[i] ? `risk to reward 1:${(r.rr[i] as number).toFixed(2)}` : undefined} cls="bull" strong={i === 0} />,
        )}
        <Level k="Reward after costs" v={r.netRr === null ? "–" : `1:${r.netRr.toFixed(2)}`} note="at the last target" />
      </dl>
      {r.trail !== null && r.trail > 0 && <p className="text-note text-muted">Half closes at TP1. The rest follows price with a trailing stop, so TP2 and TP3 are reference levels.</p>}

      <footer>
        <dl className="text-note text-muted grid grid-cols-[auto_1fr] gap-x-3">
          <dt>Market update</dt>
          <dd className="text-right">{quote.at === null ? "None" : `${ago(now - quote.at)} ago`}</dd>
          <dt>Signal generated</dt>
          <dd className="text-right">{time(r.at)}</dd>
          <dt>Data source</dt>
          <dd className="text-right">{exchangeName(r.exchange)}</dd>
        </dl>
        <div className="flex items-center justify-between gap-3 mt-3">
          <FeedBadge state={feed} />
          <button className="btn" onClick={onOpen}>
            Detailed analysis
          </button>
        </div>
      </footer>
    </article>
  );
}

function Level({ k, v, note, cls = "", strong }: { k: string; v: string; note?: string; cls?: string; strong?: boolean }) {
  return (
    <div>
      <dt>{k}</dt>
      <dd>
        <span className={`${cls} ${strong ? "font-semibold" : ""}`}>{v}</span>
        {note && <small>{note}</small>}
      </dd>
    </div>
  );
}
