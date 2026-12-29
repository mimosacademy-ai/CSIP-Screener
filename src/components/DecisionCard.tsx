"use client";

/** One answer per signal for someone new to trading: go in, wait or leave it, with the money at stake. In Malay. */
import { useEffect, useState } from "react";
import { positionSize } from "@/lib/engine/trade";
import { decide, profitAtFirstTarget, timeLeft, type Verdict } from "@/lib/plain";
import type { RankedRow } from "@/lib/queries";
import { useApi } from "@/lib/useApi";
import { useAccount } from "./account";
import { price } from "./ui";

const usdt = (v: number) => `${v.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })} USDT`;
const TONE: Record<Verdict, string> = { "BOLEH MASUK": "go", TUNGGU: "wait", LANGKAU: "skip" };

export type RankedResponse = { rows: RankedRow[]; freshness: { stale: boolean }; record: string };

/** Seconds matter here: the entry window closes and prices grow old between two answers of the server. */
function useClock() {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, []);
  return now;
}

export function DecisionCard({ row, readAt, stale, record, onOpen }: { row: RankedRow; readAt: number; stale: boolean; record: string; onOpen?: () => void }) {
  const now = useClock();
  const { equity, riskPct } = useAccount()[0];
  const long = row.direction === "LONG";
  const d = decide(row, now, { stale, sinceReadMs: Math.max(0, now - readAt) });
  const open = d.verdict !== "LANGKAU";
  const left = row.expiresAt ? Date.parse(row.expiresAt) - now : 0;
  const limit = long ? row.zoneHigh : row.zoneLow;
  // Sized for the far edge of the zone, so an entry anywhere inside it loses no more than shown.
  const size = limit !== null && row.stop !== null ? positionSize(equity, riskPct, limit, row.stop, row.costPct) : null;
  const gain = size && limit !== null && row.tp1 !== null ? profitAtFirstTarget(size.quantity, limit, row.tp1, row.costPct) : null;
  const coin = row.symbol.replace("USDT", "");

  return (
    <article className={`decision ${TONE[d.verdict]}`} lang="ms" aria-label={`${coin} ${row.direction}`}>
      <header>
        <p className="verdict">{d.verdict}</p>
        <p className="pair">
          {coin} <span className={long ? "bull" : "bear"}>{long ? "▲ Long (jangka naik)" : "▼ Short (jangka turun)"}</span>
        </p>
        <p className="text-muted">
          {d.reason} {open && left > 0 && `Sah lagi ${timeLeft(left)}.`}
        </p>
      </header>

      {open && (
        <>
          <ol className="steps">
            <Step k="Harga sekarang" v={row.price === null ? "Tiada" : price(row.price)} />
            <Step k="1. Masuk antara" v={`${price(row.zoneLow)} dan ${price(row.zoneHigh)}`} strong />
            <Step k="2. Pasang stop loss" v={price(row.stop)} cls="bear" strong />
            <Step k="3. Tutup separuh di" v={`${price(row.tp1)}, SL ke harga masuk`} cls="bull" strong />
            <Step k="4. Bakinya" v={row.trail ? `SL ikut harga, jarak ${price(row.trail)}` : `Tutup di ${price(row.tp2)} dan ${price(row.tp3)}`} />
          </ol>
          {size && (
            <dl className="money">
              <div>
                <dt>Saiz</dt>
                <dd>
                  {size.quantity.toLocaleString("en-US", { maximumSignificantDigits: 4 })} {coin}
                  <small>nilai {usdt(size.notional)}{size.leverage > 1 ? `, perlu leverage ${(Math.ceil(size.leverage * 10) / 10).toFixed(1)}x` : ""}</small>
                </dd>
              </div>
              <div>
                <dt>Jika kena SL</dt>
                <dd className="bear">
                  −{usdt(size.lossAtStop)}
                  <small>termasuk kos; lebih jika harga melompat</small>
                </dd>
              </div>
              {gain !== null && (
                <div>
                  <dt>Jika kena sasaran 1</dt>
                  <dd className={gain > 0 ? "bull" : "bear"}>
                    {gain > 0 ? "+" : "−"}
                    {usdt(Math.abs(gain))}
                    <small>jika bakinya tutup di harga masuk</small>
                  </dd>
                </div>
              )}
            </dl>
          )}
          <ul className="why">
            {row.notes.reasons.map((x) => (
              <li key={x}>
                <span className={long ? "bull" : "bear"} aria-label="Menyokong">✓</span> {x}
              </li>
            ))}
            {row.notes.cautions.map((x) => (
              <li key={x}>
                <span className="pending" aria-label="Berhati-hati">!</span> {x}
              </li>
            ))}
          </ul>
          <p className="chase">
            Langkau jika harga {long ? "melebihi" : "jatuh bawah"} {price(limit)}. Jangan kejar harga.
          </p>
        </>
      )}
      {!open && row.validity === "ACTIVE" && <p>Jika anda sudah masuk: stop loss sekarang {price(row.stop)}.</p>}
      <footer>
        <p className="text-muted">Gred {row.rating} mengukur kelengkapan syarat, bukan peluang menang. {record} Guna akaun latihan dahulu.</p>
        {onOpen && (
          <button className="btn" onClick={onOpen}>
            Lihat butiran
          </button>
        )}
      </footer>
    </article>
  );
}

function Step({ k, v, cls = "", strong }: { k: string; v: string; cls?: string; strong?: boolean }) {
  return (
    <li>
      <span className="text-muted">{k}</span>
      <span className={`${cls} ${strong ? "font-semibold" : ""}`}>{v}</span>
    </li>
  );
}

const ORDER: Verdict[] = ["BOLEH MASUK", "TUNGGU", "LANGKAU"];
const SHOWN = 3;

/** The best open signals as cards. Nothing to do is an answer too. */
export function DecisionNow({ onOpen }: { onOpen: (r: { signalId: string; published: boolean }) => void }) {
  const { data, error, at } = useApi<RankedResponse>("/api/ranked?status=OPEN", 15_000);
  const [account, setAccount] = useAccount();
  const now = useClock();
  if (!data) return <p className="text-muted" lang="ms">{error ? "Isyarat tidak dapat dibaca. Cuba semula sebentar lagi." : "Memuatkan isyarat…"}</p>;
  const verdict = (r: RankedRow) => decide(r, now, { stale: data.freshness.stale, sinceReadMs: Math.max(0, now - at) }).verdict;
  const rows = data.rows.filter((r) => r.published);
  const useful = rows.filter((r) => verdict(r) !== "LANGKAU").sort((a, b) => ORDER.indexOf(verdict(a)) - ORDER.indexOf(verdict(b)));
  const running = rows.length - useful.length;
  return (
    <section lang="ms">
      <div className="flex flex-wrap items-end gap-x-6 gap-y-3 mb-3">
        <div className="flex-1 basis-72">
          <h2>Apa perlu buat sekarang?</h2>
          <p className="text-muted">
            {useful.length ? "Jumlah di bawah dikira daripada akaun dan risiko anda." : "Tiada isyarat yang boleh dimasuki. Tidak berdagang pun satu keputusan yang baik."}
            {running > 0 && ` ${running} isyarat lain sudah berjalan dan tidak lagi sesuai untuk masuk.`}
          </p>
        </div>
        {useful.length > 0 && (
          <div className="flex gap-4">
            <label>
              <span className="block text-muted mb-1">Akaun, USDT</span>
              <input type="number" min={1} step="any" value={Number.isFinite(account.equity) ? account.equity : ""} onChange={(e) => setAccount({ equity: e.target.valueAsNumber })} className="w-28" />
            </label>
            <label>
              <span className="block text-muted mb-1">Risiko, %</span>
              <input type="number" min={0.1} max={100} step={0.1} value={Number.isFinite(account.riskPct) ? account.riskPct : ""} onChange={(e) => setAccount({ riskPct: e.target.valueAsNumber })} className="w-20" />
            </label>
          </div>
        )}
      </div>
      {useful.length > 0 && (
        <div className="decisions">
          {useful.slice(0, SHOWN).map((r) => (
            <DecisionCard key={r.signalId} row={r} readAt={at} stale={data.freshness.stale} record={data.record} onOpen={() => onOpen(r)} />
          ))}
        </div>
      )}
    </section>
  );
}

/** The card of one signal, for its own page. */
export function DecisionFor({ signalId }: { signalId: string }) {
  const { data, at } = useApi<RankedResponse>(`/api/ranked?status=ALL&signalId=${encodeURIComponent(signalId)}`, 15_000);
  const row = data?.rows[0];
  if (!data || !row) return null;
  return <DecisionCard row={row} readAt={at} stale={data.freshness.stale} record={data.record} />;
}
