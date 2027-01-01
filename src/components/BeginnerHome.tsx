"use client";

/** Home page for someone new to trading: what the market does, the open signals and what they are worth. In Malay. */
import { useEffect, useState } from "react";
import dynamic from "next/dynamic";
import Link from "next/link";
import { EVIDENCE, LONGER_EVIDENCE } from "@/lib/evidence";
import type { CoverageBrief } from "@/lib/coverage";
import type { overview } from "@/lib/queries";
import { startPriceStream, stopPriceStream } from "@/lib/stream/priceStore";
import { type Json, useApi } from "@/lib/useApi";
import { DecisionCard, type RankedResponse } from "./DecisionCard";
import { MarketField } from "./MarketField";
import { Opportunities } from "./Opportunities";
import { RecentSetups } from "./RecentSetups";
import { LivePrice } from "./ui";

const SignalDetail = dynamic(() => import("./SignalDetail").then((m) => m.SignalDetail), { ssr: false, loading: () => <p className="text-muted">Memuatkan isyarat…</p> });

type Overview = Json<Awaited<ReturnType<typeof overview>>>;

export function BeginnerHome() {
  const [selected, setSelected] = useState<string | null>(null);
  const market = useApi<Overview>("/api/overview", 15_000);
  const signals = useApi<RankedResponse>("/api/ranked?status=OPEN", 15_000);
  const coverage = useApi<Json<CoverageBrief>>("/api/v3/coverage?brief=1", 30_000).data;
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
    <div className="page space-y-12" lang="ms">
      <div className="intro">
        <div>
          <h1>Belajar membaca pasaran crypto</h1>
          <p className="text-lead mt-4 max-w-[36ch]" role="status">
            {!signals.data ? "Pasaran sedang dibaca." : stale ? "Pelayan sedang menyemak pasaran." : rows.length === 0 ? "Isyarat M15, H1 dan H4 ada di bawah. Belum ada yang lulus semakan ketat sekarang." : `Isyarat M15, H1 dan H4 ada di bawah. ${rows.length} isyarat lulus semakan ketat.`}
          </p>
          <div className="sheet mt-8 max-w-[560px]">
            <p>
              <strong>Isyarat di sini belum terbukti untung.</strong>
              <span className="block mt-2">
                Dalam ujian carta 15 minit, strategi ini rugi purata {Math.abs(EVIDENCE.averageR).toFixed(2)} USDT bagi setiap 1 USDT yang dirisikokan. Pada carta 1 jam ia rugi {Math.abs(LONGER_EVIDENCE[0].averageR).toFixed(2)} USDT. Carta 4 jam untung {LONGER_EVIDENCE[1].averageR.toFixed(2)} USDT, tetapi daripada {LONGER_EVIDENCE[1].trades} dagangan sahaja, jadi ia mungkin kebetulan. Gunakan untuk berlatih, bukan dengan duit sebenar.
              </span>
            </p>
            <Link className="btn mt-4" href="/belajar">
              Belajar cara membaca isyarat
            </Link>
          </div>
          <p className="mt-6 max-w-[56ch]">
            Berdagang sendiri di bursa?{" "}
            <Link className="link" href="/trade">
              Buka Ruang trade
            </Link>{" "}
            untuk merancang dengan harga masa nyata dan belajar pada setiap langkah.
          </p>
        </div>
        <MarketField />
      </div>

      <Opportunities lang="ms" />

      <section aria-label="Pasaran sekarang">
        <h2 className="mb-2">Pasaran sekarang</h2>
        {!market.data ? (
          <p className="text-muted">{market.error ? "Data pasaran tidak dapat dibaca. Cuba lagi sebentar." : "Memuatkan…"}</p>
        ) : (
          <dl className="border-t border-[var(--border)]">
            {coverage && (
              <div className="grid grid-cols-[1fr_auto] sm:grid-cols-[120px_160px_1fr] items-baseline gap-x-4 py-3 border-b border-[var(--rule)]">
                <dt className="font-semibold">Liputan</dt>
                <dd className="num text-lead font-semibold">{coverage.stream.receiving} pair</dd>
                <dd className="text-muted col-span-2 sm:col-span-1">
                  {coverage.stream.receiving === 0 ? "Sambungan sedang dibuka." : `dipantau secara langsung sekarang, daripada sasaran ${coverage.target}.`}
                  {coverage.current && coverage.report ? ` ${coverage.report.analysed} carta selesai dianalisis pada semakan terakhir.` : ""}
                </dd>
              </div>
            )}
            {[market.data.btc, market.data.eth].map((c) => (
              <div key={c.symbol} className="grid grid-cols-[1fr_auto] sm:grid-cols-[120px_160px_1fr] items-baseline gap-x-4 py-3 border-b border-[var(--rule)]">
                <dt className="font-semibold">{c.symbol === "BTCUSDT" ? "Bitcoin" : "Ether"}</dt>
                <dd className="num text-lead font-semibold">
                  <LivePrice symbol={c.symbol} fallback={c.price} />
                </dd>
                <dd className="text-muted col-span-2 sm:col-span-1">{marketText(c)}</dd>
              </div>
            ))}
          </dl>
        )}
      </section>

      <section aria-label="Isyarat yang disahkan">
        <h2 className="mb-2">Isyarat yang disahkan untuk latihan</h2>
        {!signals.data ? (
          <p className="text-muted">{signals.error ? "Isyarat tidak dapat dibaca. Cuba lagi sebentar." : "Memuatkan…"}</p>
        ) : rows.length === 0 ? (
          <div className="panel p-6">
            <p className="max-w-[72ch]">{stale ? "Pelayan sedang menyemak pasaran. Ini biasanya mengambil masa kurang seminit selepas link dibuka." : "Belum ada yang disahkan sekarang. Ini biasa: isyarat hanya disahkan apabila semua syarat dipenuhi."}</p>
          </div>
        ) : (
          <div className="signal-cards">
            {rows.map((r) => (
              <DecisionCard key={r.signalId} row={r} readAt={signals.at} stale={stale} record={signals.data!.record} onOpen={() => setSelected(r.signalId)} />
            ))}
          </div>
        )}
      </section>

      <RecentSetups lang="ms" />
    </div>
  );
}

/** Direction and character of the 4-hour chart, in words. */
function marketText(c: { direction: string; regime: string | null }): string {
  const way = c.direction === "UP" ? "Harga di atas purata 200 candle pada carta 4 jam" : c.direction === "DOWN" ? "Harga di bawah purata 200 candle pada carta 4 jam" : "Arah belum diketahui";
  const how: Record<string, string> = { TRENDING_UP: "dan sedang menaik.", TRENDING_DOWN: "dan sedang menurun.", RANGING: "dan bergerak mendatar.", VOLATILE: "dan bergerak lebih kasar daripada biasa." };
  return c.direction === "UP" || c.direction === "DOWN" ? `${way}${how[c.regime ?? ""] ? ` ${how[c.regime ?? ""]}` : "."}` : `${way}.`;
}
