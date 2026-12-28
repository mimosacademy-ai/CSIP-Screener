"use client";

/** How much to buy or sell so that the stop loses a chosen share of the account. Nothing here is sent anywhere. */
import { useState } from "react";
import { positionSize } from "@/lib/engine/trade";
import { price } from "./ui";

const KEY = "position-size";
const DEFAULTS = { equity: 1000, riskPct: 0.5 };

function stored(): typeof DEFAULTS {
  try {
    const v = JSON.parse(localStorage.getItem(KEY) ?? "null") as Partial<typeof DEFAULTS> | null;
    return { equity: Number(v?.equity) || DEFAULTS.equity, riskPct: Number(v?.riskPct) || DEFAULTS.riskPct };
  } catch {
    return DEFAULTS;
  }
}

const usdt = (v: number) => `${v.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })} USDT`;

export function PositionSize({ entry, stop, costPct, coin }: { entry: number; stop: number; costPct: number; coin: string }) {
  const [v, setV] = useState(stored);
  const set = (patch: Partial<typeof DEFAULTS>) => {
    const next = { ...v, ...patch };
    setV(next);
    try {
      localStorage.setItem(KEY, JSON.stringify(next));
    } catch {
      /* private browsing: works for this visit only */
    }
  };
  const p = positionSize(v.equity, v.riskPct, entry, stop, costPct);
  return (
    <section className="panel p-3 sm:p-4">
      <h2>Position size</h2>
      <div className="mt-3 flex flex-wrap items-end gap-x-8 gap-y-3">
        <label className="block">
          <span className="block text-muted mb-1">Account, USDT</span>
          <input type="number" min={1} step="any" value={Number.isFinite(v.equity) ? v.equity : ""} onChange={(e) => set({ equity: e.target.valueAsNumber })} className="w-36" />
        </label>
        <label className="block">
          <span className="block text-muted mb-1">Risk per trade, %</span>
          <input type="number" min={0.1} max={100} step={0.1} value={Number.isFinite(v.riskPct) ? v.riskPct : ""} onChange={(e) => set({ riskPct: e.target.valueAsNumber })} className="w-28" />
        </label>
        {p ? (
          <dl className="flex flex-wrap gap-x-8 gap-y-3">
            <Value k="Size" v={`${p.quantity.toLocaleString("en-US", { maximumSignificantDigits: 4 })} ${coin}`} strong />
            <Value k="Worth" v={usdt(p.notional)} />
            <Value k="Leverage needed" v={p.leverage <= 1 ? "None" : `At least ${(Math.ceil(p.leverage * 10) / 10).toFixed(1)}x`} />
            <Value k="Lost at the stop" v={`${usdt(p.lossAtStop)}, costs included`} />
          </dl>
        ) : (
          <p className="text-muted">Enter an account size and a risk above zero.</p>
        )}
      </div>
      <p className="text-muted mt-3 max-w-[80ch]">
        For an entry at {price(entry)} and a stop at {price(stop)}. A price gap can lose more. {v.riskPct > 2 && "Above 2% per trade, a normal losing streak takes a large part of the account. "}These numbers stay in this browser, and no order is placed.
      </p>
    </section>
  );
}

function Value({ k, v, strong }: { k: string; v: string; strong?: boolean }) {
  return (
    <div>
      <dt className="text-muted mb-1">{k}</dt>
      <dd className={strong ? "font-semibold text-[16px]" : ""}>{v}</dd>
    </div>
  );
}
