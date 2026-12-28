"use client";

/** Strategy, cost and scan settings. Trade rules are saved as the Custom preset. */
import { useEffect, useState } from "react";
import type { AppSettings, PresetConfig } from "@/lib/config";

type Presets = { active: string; activeConfig: PresetConfig; presets: Array<{ id: string; name: string; configuration: PresetConfig }> };
type Field = { label: string; help?: string; unit?: string; step?: number; min: number; max: number };

const WEIGHTS: Array<[keyof PresetConfig["weights"], string]> = [
  ["smc", "Ultimate SMC"],
  ["vuManChu", "VuManChu Cipher B"],
  ["mtfAlignment", "Higher timeframes"],
  ["ema200", "EMA200"],
  ["macd", "MACD"],
  ["asi", "ASI(10)"],
  ["atr", "ATR(14)"],
];

export function SettingsView() {
  const [settings, setSettings] = useState<AppSettings | null>(null);
  const [preset, setPreset] = useState<PresetConfig | null>(null);
  const [active, setActive] = useState("");
  const [names, setNames] = useState<Array<{ id: string; name: string }>>([]);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);

  const load = async () => {
    try {
      const [s, p] = await Promise.all([fetch("/api/settings", { cache: "no-store" }), fetch("/api/presets", { cache: "no-store" })]);
      const presets = (await p.json()) as Presets;
      setSettings((await s.json()) as AppSettings);
      setPreset(presets.activeConfig);
      setActive(presets.active);
      setNames(presets.presets);
    } catch {
      setMessage({ ok: false, text: "Settings could not be loaded. Check that the server and database are running." });
    }
  };
  useEffect(() => {
    const t = setTimeout(() => void load(), 0);
    return () => clearTimeout(t);
  }, []);

  if (!settings || !preset) return <div className="page">{message ? <p className="bear">{message.text}</p> : <p className="text-muted">Loading…</p>}</div>;

  const send = async (url: string, method: string, body: unknown, done: string) => {
    setBusy(true);
    const res = await fetch(url, { method, headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    const j = (await res.json()) as { error?: string; rejected?: string[]; errors?: string[] };
    setMessage(res.ok ? { ok: true, text: done } : { ok: false, text: [...(j.rejected ?? []), ...(j.errors ?? [])].join("; ") || j.error || "Not saved." });
    if (res.ok) await load();
    setBusy(false);
  };
  const total = WEIGHTS.reduce((a, [k]) => a + preset.weights[k], 0);
  const setP = (patch: Partial<PresetConfig>) => setPreset({ ...preset, ...patch });
  const setS = (patch: Partial<AppSettings>) => setSettings({ ...settings, ...patch });
  const setC = (patch: Partial<AppSettings["confluence"]>) => setS({ confluence: { ...settings.confluence, ...patch } });

  return (
    <div className="page space-y-8 !max-w-[980px]">
      <div>
        <h1>Settings</h1>
        <p className="text-muted">Changes apply from the next scan. Signals already published keep their levels.</p>
      </div>
      {message && (
        <p role="status" className={message.ok ? "bull" : "bear"}>
          {message.text}
        </p>
      )}

      <form
        className="panel p-4 sm:p-6 space-y-5"
        onSubmit={(e) => {
          e.preventDefault();
          const { minScore, minRiskReward, tpR, entryToleranceAtr, expiryCandles, slAtrBuffer, weights } = preset;
          void send("/api/presets", "POST", { action: "edit", config: { minScore, minRiskReward, tpR, entryToleranceAtr, expiryCandles, slAtrBuffer, weights } }, "Trade rules saved as the Custom preset.");
        }}
      >
        <div className="flex flex-wrap items-end gap-3">
          <div className="flex-1 basis-72">
            <h2>Trade rules</h2>
            <p className="text-muted">Pick a preset, or change values and save them as Custom.</p>
          </div>
          <select aria-label="Preset" value={active} disabled={busy} onChange={(e) => void send("/api/presets", "POST", { action: "select", id: e.target.value }, "Preset changed.")}>
            {names.map((n) => (
              <option key={n.id} value={n.id}>
                {n.name}
              </option>
            ))}
          </select>
        </div>
        <div className="grid sm:grid-cols-2 gap-x-8 gap-y-4">
          <Num label="Minimum score" min={0} max={100} value={preset.minScore} onChange={(v) => setP({ minScore: v })} />
          <Num label="Minimum reward after costs" unit="R" min={0.5} max={10} step={0.1} value={preset.minRiskReward} onChange={(v) => setP({ minRiskReward: v })} />
          <Num label="Entry zone" unit="ATR" help="Distance from the signal price that still counts as an entry" min={0.05} max={2} step={0.05} value={preset.entryToleranceAtr} onChange={(v) => setP({ entryToleranceAtr: v })} />
          <Num label="Entry window" unit="candles" min={1} max={50} value={preset.expiryCandles} onChange={(v) => setP({ expiryCandles: v })} />
          <Num label="Room beyond the swept level" unit="ATR" min={0} max={3} step={0.05} value={preset.slAtrBuffer} onChange={(v) => setP({ slAtrBuffer: v })} />
          <div className="grid grid-cols-3 gap-2">
            {([0, 1, 2] as const).map((i) => (
              <Num key={i} label={`TP${i + 1}`} unit="R" min={0.5} max={20} step={0.1} value={preset.tpR[i]} onChange={(v) => setP({ tpR: preset.tpR.map((x, k) => (k === i ? v : x)) as [number, number, number] })} />
            ))}
          </div>
        </div>
        <fieldset>
          <legend className="mb-2">
            Score weights <span className={total === 100 ? "text-muted" : "bear"}>add up to {total}{total === 100 ? "" : ", must be 100"}</span>
          </legend>
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-x-4 gap-y-3">
            {WEIGHTS.map(([k, label]) => (
              <Num key={k} label={label} min={0} max={100} value={preset.weights[k]} onChange={(v) => setP({ weights: { ...preset.weights, [k]: v } })} />
            ))}
          </div>
        </fieldset>
        <button className="btn btn-primary" disabled={busy || total !== 100}>
          Save trade rules
        </button>
      </form>

      <form
        className="panel p-4 sm:p-6 space-y-5"
        onSubmit={(e) => {
          e.preventDefault();
          const { confluence, exchange, universeSize, minTurnover24hUsd, feeRatePct, slippagePct, fundingReservePct, maxStopAtrMultiple, maxHoldBars } = settings;
          void send("/api/settings", "PUT", { confluence, exchange, universeSize, minTurnover24hUsd, feeRatePct, slippagePct, fundingReservePct, maxStopAtrMultiple, maxHoldBars }, "Settings saved.");
        }}
      >
        <h2>Signals, market and costs</h2>
        <div className="grid sm:grid-cols-2 gap-x-8 gap-y-4">
          <Num label="SMC signal stays valid for" unit="candles" min={0} max={20} value={settings.confluence.smcWindowBars} onChange={(v) => setC({ smcWindowBars: v })} />
          <Num label="Cipher B trigger stays valid for" unit="candles" min={0} max={50} value={settings.confluence.vmcWindowBars} onChange={(v) => setC({ vmcWindowBars: v })} />
          <Num label="Confirmations required" unit="of EMA200, MACD, ASI" min={0} max={3} value={settings.confluence.minConfirmations} onChange={(v) => setC({ minConfirmations: v })} />
          <Num label="Widest stop allowed" unit="ATR" min={0.5} max={20} step={0.1} value={settings.maxStopAtrMultiple} onChange={(v) => setS({ maxStopAtrMultiple: v })} />
          <Num label="Close a trade after" unit="candles" min={1} max={1000} value={settings.maxHoldBars} onChange={(v) => setS({ maxHoldBars: v })} />
          <label className="block">
            <span className="block mb-1">Exchange</span>
            <select value={settings.exchange} onChange={(e) => setS({ exchange: e.target.value as AppSettings["exchange"] })}>
              {["PIONEX", "BINANCE", "BYBIT", "OKX"].map((x) => (
                <option key={x}>{x}</option>
              ))}
            </select>
          </label>
          <Num label="Most pairs to scan" min={1} max={300} value={settings.universeSize} onChange={(v) => setS({ universeSize: v })} />
          <Num label="Minimum 24h volume" unit="USDT" min={0} max={1e10} step={100000} value={settings.minTurnover24hUsd} onChange={(v) => setS({ minTurnover24hUsd: v })} />
          <Num label="Fee per side" unit="%" help="An estimate. Check your own fee tier" min={0} max={1} step={0.005} value={settings.feeRatePct} onChange={(v) => setS({ feeRatePct: v })} />
          <Num label="Slippage per side" unit="%" min={0} max={1} step={0.005} value={settings.slippagePct} onChange={(v) => setS({ slippagePct: v })} />
          <Num label="Funding allowance per trade" unit="%" min={0} max={1} step={0.005} value={settings.fundingReservePct} onChange={(v) => setS({ fundingReservePct: v })} />
        </div>
        <button className="btn btn-primary" disabled={busy}>
          Save settings
        </button>
      </form>
    </div>
  );
}

function Num({ label, help, unit, step = 1, min, max, value, onChange }: Field & { value: number; onChange: (v: number) => void }) {
  return (
    <label className="block">
      <span className="block mb-1">{label}</span>
      <span className="flex items-center gap-2">
        <input type="number" required min={min} max={max} step={step} value={Number.isFinite(value) ? value : ""} onChange={(e) => onChange(e.target.valueAsNumber)} className="w-full max-w-36" />
        {unit && <span className="text-muted">{unit}</span>}
      </span>
      {help && <span className="block text-[13px] text-muted mt-1">{help}</span>}
    </label>
  );
}
