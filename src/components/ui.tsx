"use client";

/** Small shared pieces: number formats, status badges and the condition list. */
import { validityLabel } from "@/lib/engine/validity";
import type { FeedState } from "@/lib/stream/status";
import { useLivePrice } from "@/lib/stream/priceStore";

export type Gate = { name: string; pass: boolean; reason: string };

export function price(v: number | null | undefined): string {
  if (v === null || v === undefined || !Number.isFinite(v)) return "–";
  const a = Math.abs(v);
  const d = a >= 1000 ? 1 : a >= 10 ? 2 : a >= 1 ? 4 : a === 0 ? 0 : Math.min(10, 3 - Math.floor(Math.log10(a)));
  return v.toLocaleString("en-US", { minimumFractionDigits: d, maximumFractionDigits: d });
}
export const signed = (v: number | null | undefined, d = 2, unit = ""): string => {
  if (v === null || v === undefined || !Number.isFinite(v)) return "–";
  const s = Math.abs(v).toFixed(d);
  return `${Number(s) === 0 ? "" : v > 0 ? "+" : "−"}${s}${unit}`;
};
export const tone = (v: number | null | undefined) => (!v || Math.abs(v) < 0.005 ? "" : v > 0 ? "bull" : "bear");
export const utc = (v: string | number | null | undefined) => (v ? new Date(v).toISOString().slice(0, 16).replace("T", " ") : "–");

export function Side({ d }: { d: string }) {
  return <span className={`badge ${d === "LONG" ? "badge-bull" : "badge-bear"}`}>{d === "LONG" ? "▲ Long" : "▼ Short"}</span>;
}

export function StatusBadge({ status, title }: { status: string; title?: string }) {
  const v = validityLabel(status);
  const text = v.text.charAt(0) + v.text.slice(1).toLowerCase().replace(/\btp(\d)/g, "TP$1");
  return (
    <span className={`badge badge-${v.tone}`} title={title}>
      {text.replace(/^Tp/, "TP")}
    </span>
  );
}

/** With or against Bitcoin. A label, not a condition. */
export function BtcBadge({ v }: { v: string | null | undefined }) {
  if (v !== "WITH" && v !== "AGAINST") return null;
  return (
    <span
      className="badge badge-neutral"
      title={`Bitcoin was on the ${v === "WITH" ? "same" : "opposite"} side of its EMA200 when this signal was confirmed. For information only: it does not affect the signal.`}
    >
      {v === "WITH" ? "With BTC" : "Against BTC"}
    </span>
  );
}

export function GateList({ gates, direction }: { gates: Gate[]; direction: string }) {
  return (
    <ul className="px-4 pb-3">
      {gates.map((g) => (
        <li key={g.name} className="grid grid-cols-[18px_150px_1fr] gap-x-2 py-1 items-baseline">
          <span aria-label={g.pass ? "Met" : "Not met"} className={g.pass ? (direction === "LONG" ? "bull" : "bear") : "text-muted"}>
            {g.pass ? "■" : "□"}
          </span>
          <span>{g.name}</span>
          <span className="text-muted">{g.reason}</span>
        </li>
      ))}
    </ul>
  );
}

/** `exchange` keeps another market's price from standing in for a signal's own. */
export function LivePrice({ symbol, fallback, exchange }: { symbol: string; fallback: number | null; exchange?: string }) {
  const p = useLivePrice(symbol);
  if (!p || (exchange && p.provider !== exchange)) return <span className="text-muted">{price(fallback)}</span>;
  return (
    <span className={p.stale ? "text-muted" : ""} title={p.stale ? "This price is out of date" : undefined}>
      {price(p.price)}
    </span>
  );
}

/** TRENDING_UP becomes "Trending up". */
export const words = (v: string | null | undefined) => {
  if (!v) return "–";
  const t = v.replace(/_/g, " ").toLowerCase();
  return t.charAt(0).toUpperCase() + t.slice(1);
};
export const ago = (ms: number | null | undefined) => {
  if (ms === null || ms === undefined) return "–";
  const s = Math.max(0, Math.round(ms / 1000));
  return s < 60 ? `${s}s` : s < 3600 ? `${Math.floor(s / 60)}m` : s < 86_400 ? `${Math.floor(s / 3600)}h ${Math.floor((s % 3600) / 60)}m` : `${Math.floor(s / 86_400)}d`;
};
const VALIDITY_TONE: Record<string, string> = { "VALID TO ENTER": "bull", ACTIVE: "bull", "WAITING FOR ENTRY": "pending", "NO LIVE DATA": "pending", INVALIDATED: "bear" };
export const Validity = ({ v, title }: { v: string; title?: string }) => (
  <span className={`badge badge-${VALIDITY_TONE[v] ?? "neutral"}`} title={title}>
    {words(v)}
  </span>
);
const STANCE_TONE: Record<string, string> = { LONG: "bull", SHORT: "bear", ALLOWED: "bull", VETO: "bear", REJECT: "bear" };
export const Stance = ({ v }: { v: string }) => <span className={`badge badge-${STANCE_TONE[v] ?? "neutral"}`}>{v === "LONG" ? "▲ Long" : v === "SHORT" ? "▼ Short" : words(v)}</span>;

export function Figure({ k, v, note, cls = "" }: { k: string; v: string; note?: string; cls?: string }) {
  return (
    <div>
      <dt className="text-muted">{k}</dt>
      <dd>
        <span className={`text-lead font-semibold ${cls}`} style={{ fontStretch: "88%" }}>
          {v}
        </span>
        {note && <span className="block text-note text-muted">{note}</span>}
      </dd>
    </div>
  );
}

const FEED: Record<FeedState, [string, string]> = {
  LIVE: ["bull", "Prices arrive from the first-choice exchange."],
  "BACKUP ACTIVE": ["pending", "Prices are live, from the backup exchange."],
  RECONNECTING: ["pending", "The connection was interrupted and is being restored."],
  "STALE DATA": ["bear", "The newest price is too old to act on."],
  DISCONNECTED: ["bear", "No prices are arriving."],
};
export const FeedBadge = ({ state }: { state: FeedState }) => (
  <span className={`badge badge-${FEED[state][0]}`} title={FEED[state][1]}>
    <span aria-hidden>●</span> {words(state)}
  </span>
);
