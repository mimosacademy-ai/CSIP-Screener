"use client";

/** The pairs with the most conditions met, one cell per condition. It shows how far the market is from a setup, which is not a signal. In Malay. */
import Link from "next/link";
import { GATE_COLUMNS, OLD_MS } from "@/lib/gates";
import type { BoardResponse } from "@/lib/types";
import { useApi } from "@/lib/useApi";

const SHOWN = 12;
const coin = (symbol: string) => symbol.replace("USDT", "");

export function MarketField() {
  const { data, error, at } = useApi<BoardResponse>("/api/v3/board?limit=450", 60_000);
  const newest = Math.max(0, ...(data?.rows ?? []).map((r) => Date.parse(r.checkedAt)));
  const old = !newest || at - newest > OLD_MS;
  const rows = (data?.rows ?? [])
    .map((r) => ({ r, met: GATE_COLUMNS.map((c) => r.detail.gates.some((g) => g.name === c.name && g.pass)) }))
    .map((x) => ({ ...x, n: x.met.filter(Boolean).length }))
    .sort((a, b) => b.n - a.n)
    .slice(0, SHOWN);
  return (
    <section aria-labelledby="field-title">
      <h2 id="field-title">Paling hampir memenuhi syarat</h2>
      {!data || old ? (
        <p className="text-muted mt-2 min-h-[320px]">
          {error && !data ? "Papan syarat tidak dapat dibaca. Ia dicuba semula setiap minit." : !data ? "Memuatkan…" : "Pelayan baru bangun dan sedang menyemak pasaran. Papan ini muncul selepas semakan pertama selesai, biasanya dalam seminit."}
        </p>
      ) : (
        <>
          <p className="text-muted mt-1 mb-4">
            Setiap petak ialah satu syarat. <span className="bull">Hijau</span> untuk jangka naik, <span className="bear">merah</span> untuk jangka turun, kosong jika belum dipenuhi. Isyarat perlukan kesemua {GATE_COLUMNS.length}.
          </p>
          <ol className="field">
            {rows.map(({ r, met, n }) => {
              const long = r.detail.direction === "LONG";
              return (
                <li key={`${r.symbol}:${r.timeframe}`}>
                  <Link className="field-row" href={`/analysis/${r.symbol}`}>
                    <span className="font-semibold truncate">{coin(r.symbol)}</span>
                    <span className="field-cells" aria-hidden>
                      {met.map((ok, i) => (
                        <span key={i} title={GATE_COLUMNS[i].name} className={`cell ${ok ? (long ? "long" : "short") : ""}`} style={{ "--i": i } as React.CSSProperties} />
                      ))}
                    </span>
                    <span className="num text-muted">
                      {n}/{met.length}
                      <span className="sr-only"> syarat, jangka {long ? "naik" : "turun"}</span>
                    </span>
                  </Link>
                </li>
              );
            })}
          </ol>
        </>
      )}
    </section>
  );
}
