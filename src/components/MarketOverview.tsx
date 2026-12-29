"use client";

import type { overview } from "@/lib/queries";
import { type Json, useApi } from "@/lib/useApi";
import { ago, LivePrice, words } from "./ui";

type Overview = Json<Awaited<ReturnType<typeof overview>>>;

const volatility = (rank: number | null) => (rank === null ? "Unknown" : rank >= 0.8 ? "High" : rank <= 0.2 ? "Low" : "Normal");
const LEFT_OUT: Record<string, string> = { nonTradable: "not trading", quoteMismatch: "not quoted in USDT", lowTurnover: "too little volume", missingTicker: "no price", otherMarket: "a market you switched off", wideSpread: "spread too wide", bigMove: "moved too far in 24 hours", newListing: "listed too recently" };

export function MarketOverview() {
  const { data, error } = useApi<Overview>("/api/overview", 15_000);
  if (!data) return <p className="text-muted">{error ?? "Loading the market…"}</p>;
  const { freshness: f, source, pairs, lastScan, progress } = data;
  const left = Object.entries(pairs.left ?? {}).filter(([, n]) => typeof n === "number" && n > 0);
  const scanning = progress?.status === "SCANNING" ? progress : null;
  return (
    <section aria-label="Market overview" className="panel">
      {f.stale && (
        <p role="status" className="pending px-4 pt-3">
          Market data is out of date, so no signal is shown as valid to enter.
        </p>
      )}
      <dl className="grid grid-cols-2 lg:grid-cols-4 gap-x-8 gap-y-4 p-4">
        {[data.btc, data.eth].map((c) => (
          <div key={c.symbol}>
            <dt className="text-muted">{c.symbol === "BTCUSDT" ? "Bitcoin" : "Ether"}</dt>
            <dd>
              <span className="text-[20px] font-semibold" style={{ fontStretch: "88%" }}>
                <LivePrice symbol={c.symbol} fallback={c.price} />
              </span>
              <span className={`ml-2 ${c.direction === "UP" ? "bull" : c.direction === "DOWN" ? "bear" : "text-muted"}`} title="Side of the EMA200 on 4H">
                {c.direction === "UP" ? "▲ Above EMA200" : c.direction === "DOWN" ? "▼ Below EMA200" : "Direction unknown"}
              </span>
              <span className="block text-[13px] text-muted">
                {words(c.regime)} on 4H, {words(c.regime1h).toLowerCase()} on 1H. Volatility {volatility(c.volatility).toLowerCase()}.
              </span>
            </dd>
          </div>
        ))}
        <div>
          <dt className="text-muted">Data source</dt>
          <dd>
            <span className="text-[20px] font-semibold" style={{ fontStretch: "88%" }}>
              {words(source.active)} futures
            </span>
            <span className={`block text-[13px] ${source.failover ? "pending" : "text-muted"}`} title={source.reports.map((r) => `${r.id}: ${r.detail}`).join("\n")}>
              {source.failover ? `Replacing ${words(source.primary)}, which cannot be reached. ` : ""}Price {f.priceAgeSeconds === null ? "not received yet" : `${ago(f.priceAgeSeconds * 1000)} old`}.
            </span>
          </dd>
        </div>
        <div>
          <dt className="text-muted">Pairs scanned</dt>
          <dd>
            <span className="text-[20px] font-semibold" style={{ fontStretch: "88%" }}>
              {scanning ? `${scanning.completedTasks} of ${scanning.totalTasks}` : pairs.active}
            </span>
            <span className="block text-[13px] text-muted">
              {scanning ? "Scan running." : lastScan?.at ? `Last scan ${ago(f.scanAgeSeconds === null ? null : f.scanAgeSeconds * 1000)} ago found ${lastScan.setupsFound ?? 0} SMC setups.` : "No scan has finished yet."}{" "}
              {left.length > 0 && <span title={left.map(([k, n]) => `${n} ${LEFT_OUT[k] ?? words(k).toLowerCase()}`).join("\n")}>{left.reduce((a, [, n]) => a + (n as number), 0)} pairs left out.</span>}
            </span>
          </dd>
        </div>
      </dl>
    </section>
  );
}
