"use client";

/** Home page for someone new to trading: what the market does, the open signals and what they are worth. In Malay. */
import { useEffect, useState } from "react";
import dynamic from "next/dynamic";
import Link from "next/link";
import { EVIDENCE } from "@/lib/evidence";
import type { overview } from "@/lib/queries";
import { startPriceStream, stopPriceStream } from "@/lib/stream/priceStore";
import { type Json, useApi } from "@/lib/useApi";
import { DecisionCard, type RankedResponse } from "./DecisionCard";
import { LivePrice } from "./ui";

const SignalDetail = dynamic(() => import("./SignalDetail").then((m) => m.SignalDetail), { ssr: false, loading: () => <p className="text-muted">Memuatkan isyarat…</p> });

type Overview = Json<Awaited<ReturnType<typeof overview>>>;

export function BeginnerHome() {
  const [selected, setSelected] = useState<string | null>(null);
  const market = useApi<Overview>("/api/overview", 15_000);
  const signals = useApi<RankedResponse>("/api/ranked?status=OPEN", 15_000);
  useEffect(() => {
    startPriceStream();
    return () => stopPriceStream();
  }, []);

  if (selected) {
    return (
      <div className="page">
        <SignalDetail signalId={selected} onBack={() => setSelected(null)} backLabel="Kembali" />
      </div>
    );
  }

  const rows = (signals.data?.rows ?? []).filter((r) => r.published);
  const stale = signals.data?.freshness.stale ?? true;
  return (
    <div className="page space-y-8" lang="ms">
      <div className="lesson">
        <h1>Belajar membaca pasaran crypto</h1>
        <p className="unproven mt-3">
          <strong>Isyarat di sini belum terbukti untung.</strong> Dalam ujian {EVIDENCE.trades.toLocaleString("en-US")} dagangan lalu, strategi ini rugi purata {Math.abs(EVIDENCE.averageR).toFixed(2)} USDT bagi setiap 1 USDT yang dirisikokan. Gunakan untuk
          berlatih, bukan dengan duit sebenar.
        </p>
        <p className="mt-3">
          <Link className="text-[var(--accent)] hover:underline" href="/belajar">
            Cara membaca isyarat dan maksud istilah
          </Link>
        </p>
      </div>

      <section aria-label="Pasaran sekarang">
        <h2 className="mb-2">Pasaran sekarang</h2>
        {!market.data ? (
          <p className="text-muted">{market.error ? "Data pasaran tidak dapat dibaca. Cuba lagi sebentar." : "Memuatkan…"}</p>
        ) : (
          <div className="grid sm:grid-cols-2 gap-3 max-w-[900px]">
            {[market.data.btc, market.data.eth].map((c) => (
              <div key={c.symbol} className="panel p-4">
                <p className="text-muted">{c.symbol === "BTCUSDT" ? "Bitcoin" : "Ether"}</p>
                <p className="text-[20px] font-semibold">
                  <LivePrice symbol={c.symbol} fallback={c.price} />
                </p>
                <p>{marketText(c)}</p>
              </div>
            ))}
          </div>
        )}
      </section>

      <section aria-label="Isyarat untuk latihan">
        <h2 className="mb-2">Isyarat untuk latihan</h2>
        {!signals.data ? (
          <p className="text-muted">{signals.error ? "Isyarat tidak dapat dibaca. Cuba lagi sebentar." : "Memuatkan…"}</p>
        ) : rows.length === 0 ? (
          <div className="panel p-4 lesson">
            <p>{stale ? "Pelayan sedang menyemak pasaran. Ini biasanya mengambil masa kurang seminit selepas link dibuka." : "Tiada isyarat sekarang. Ini biasa: isyarat hanya keluar apabila semua syarat dipenuhi."}</p>
          </div>
        ) : (
          <div className="signal-cards">
            {rows.map((r) => (
              <DecisionCard key={r.signalId} row={r} readAt={signals.at} stale={stale} record={signals.data!.record} onOpen={() => setSelected(r.signalId)} />
            ))}
          </div>
        )}
      </section>
    </div>
  );
}

/** Direction and character of the 4-hour chart, in words. */
function marketText(c: { direction: string; regime: string | null }): string {
  const way = c.direction === "UP" ? "Harga di atas purata 200 candle pada carta 4 jam" : c.direction === "DOWN" ? "Harga di bawah purata 200 candle pada carta 4 jam" : "Arah belum diketahui";
  const how: Record<string, string> = { TRENDING_UP: "dan sedang menaik.", TRENDING_DOWN: "dan sedang menurun.", RANGING: "dan bergerak mendatar.", VOLATILE: "dan bergerak lebih kasar daripada biasa." };
  return c.direction === "UP" || c.direction === "DOWN" ? `${way}${how[c.regime ?? ""] ? ` ${how[c.regime ?? ""]}` : "."}` : `${way}.`;
}
