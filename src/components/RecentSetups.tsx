"use client";

/** Every setup of the last 24 hours and what became of it, so that nothing is lost while the server sleeps. Never mixed with confirmed signals. */
import { useState } from "react";
import type { Recent } from "@/lib/engine/recent";
import { type Json, useApi } from "@/lib/useApi";
import { price, Side, signed, tone, utc } from "./ui";

type Data = Json<Recent>;
type Row = Data["rows"][number];
export type Lang = "ms" | "en";
const SHOWN = 10;

const TEXT = {
  ms: {
    title: "Setup 24 jam lalu",
    intro: "Semua setup yang cukup syarat dalam 24 jam lalu, termasuk yang keluar semasa pelayan tidur. Ini rujukan untuk latihan, bukan isyarat yang disahkan: panel tidak menilainya dan akaun latihan tidak memasukinya, kecuali yang bertanda Isyarat.",
    wait: "Pelayan baru bangun dan sedang membaca semula 24 jam lalu. Senarai ini muncul selepas semakan pertama selesai.",
    fail: "Senarai ini tidak dapat dibaca. Cuba lagi sebentar.",
    none: (n: number) => `Tiada setup yang cukup syarat pada ${n} pair dalam 24 jam lalu.`,
    unread: (n: number) => ` ${n} carta tidak dapat dibaca.`,
    sum: (n: number, up: number, avg: number) => `${n} sudah tamat: ${up} untung, ${n - up} rugi, purata ${avg > 0 ? "untung" : "rugi"} ${Math.abs(avg).toFixed(2)} USDT bagi setiap 1 USDT yang dirisikokan, selepas kos.`,
    head: ["Pair", "Arah", "Keadaan sekarang", "Keputusan", "Zon masuk", "Stop loss", "TP1", "Skor", "Muncul pada (UTC)"],
    signal: "Isyarat", hold: "Pair ditahan", more: (n: number) => `Tunjuk ${n} lagi`,
  },
  en: {
    title: "Setups of the last 24 hours",
    intro: "Every setup that met all conditions, those that formed while the server slept included. For reference, not confirmed signals: the panel has not judged them and the practice account did not take them, except the ones marked Signal.",
    wait: "The server has just woken up and is reading the last 24 hours again. The list appears after the first check.",
    fail: "This list could not be read. It is tried again by itself.",
    none: (n: number) => `No setup met every condition on ${n} pairs in the last 24 hours.`,
    unread: (n: number) => ` ${n} charts could not be read.`,
    sum: (n: number, up: number, avg: number) => `${n} ended: ${up} up, ${n - up} down, ${signed(avg)}R on average after costs.`,
    head: ["Pair", "Side", "Now", "Result", "Entry zone", "Stop", "TP1", "Score", "Confirmed (UTC)"],
    signal: "Signal", hold: "Pair on hold", more: (n: number) => `Show the other ${n}`,
  },
} as const;

const NOW: Record<Lang, Record<string, string>> = {
  ms: { IN_ZONE: "Harga dalam zon masuk", AWAY: "Harga di luar zon masuk", NO_PRICE: "Tiada harga terkini", RUNNING: "Sudah berjalan, terlambat untuk masuk" },
  en: { IN_ZONE: "Price in the entry zone", AWAY: "Price outside the entry zone", NO_PRICE: "No current price", RUNNING: "Running, too late to enter" },
};
const ENDED: Record<Lang, Record<string, string>> = {
  ms: { STOP_LOSS_HIT: "Kena stop loss", CLOSED_TRAIL: "Tamat selepas TP1", CLOSED_BE: "Tamat pada harga masuk selepas TP1", TP3_HIT: "Capai semua sasaran", CLOSED_TIME: "Tamat tempoh pegangan", MISSED_ENTRY: "Harga lari sebelum masuk", INVALIDATED: "Terbatal sebelum masuk" },
  en: { STOP_LOSS_HIT: "Stop loss hit", CLOSED_TRAIL: "Closed after TP1", CLOSED_BE: "Closed at entry after TP1", TP3_HIT: "All targets hit", CLOSED_TIME: "Held for the longest time", MISSED_ENTRY: "Price left before entry", INVALIDATED: "Invalid before entry" },
};
const now = (r: Row, lang: Lang) => (r.standing === "ENDED" ? (ENDED[lang][r.status] ?? (lang === "ms" ? "Tamat tanpa masuk" : "Expired without entry")) : NOW[lang][r.standing]);

export function RecentSetups({ lang }: { lang: Lang }) {
  const { data, error } = useApi<Data>("/api/v3/recent", 60_000);
  return <RecentList data={data} error={error} lang={lang} />;
}

export function RecentList({ data, error, lang }: { data: Data | null; error: string | null; lang: Lang }) {
  const [all, setAll] = useState(false);
  const t = TEXT[lang];
  const e = data?.ended;
  return (
    <section aria-label={t.title} lang={lang}>
      <h2>
        {t.title}
        {data?.ready && <span className="text-muted font-normal"> {data.rows.length}</span>}
      </h2>
      <p className="text-muted max-w-[80ch] mb-2">{t.intro}</p>
      {!data || !data.ready ? (
        <p className="text-muted">{error && !data ? t.fail : t.wait}</p>
      ) : (
        <>
          {e && e.averageR !== null && <p className="mb-2 max-w-[80ch]">{t.sum(e.trades, e.up, e.averageR)}</p>}
          {data.rows.length === 0 ? (
            <p className="text-muted">{t.none(data.pairs)}</p>
          ) : (
            <div className="panel overflow-x-auto" tabIndex={0}>
              <table className="grid-table screener">
                <thead>
                  <tr>
                    {t.head.map((h, i) => (
                      <th key={h} className={i > 2 && i < 8 ? "num" : ""}>
                        {h}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {data.rows.slice(0, all ? undefined : SHOWN).map((r) => (
                    <tr key={r.id}>
                      <td>
                        <span className="font-semibold">{r.symbol.replace("USDT", "")}</span> <span className="text-muted">{r.tf}</span>
                        {r.published && <span className="badge badge-neutral ml-2">{t.signal}</span>}
                        {r.hold && (
                          <span className="badge badge-pending ml-2" title={r.hold}>
                            {t.hold}
                          </span>
                        )}
                      </td>
                      <td>
                        <Side d={r.direction} />
                      </td>
                      <td>{now(r, lang)}</td>
                      <td className={`num ${tone(r.r ?? r.openR)}`}>{r.r !== null ? `${signed(r.r)}R` : r.openR !== null ? `${signed(r.openR)}R` : "–"}</td>
                      <td className="num">
                        {price(r.zoneLow)} – {price(r.zoneHigh)}
                      </td>
                      <td className="num">{price(r.stop)}</td>
                      <td className="num">{price(r.tp1)}</td>
                      <td className="num">{r.score}</td>
                      <td>{utc(r.confirmedAt)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
              {!all && data.rows.length > SHOWN && (
                <div className="p-3">
                  <button className="btn" onClick={() => setAll(true)}>
                    {t.more(data.rows.length - SHOWN)}
                  </button>
                </div>
              )}
            </div>
          )}
          {data.unread > 0 && <p className="text-note text-muted mt-2">{t.unread(data.unread).trim()}</p>}
        </>
      )}
    </section>
  );
}
