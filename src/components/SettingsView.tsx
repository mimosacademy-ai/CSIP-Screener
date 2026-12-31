"use client";

/** Strategy, cost and scan settings. Trade rules are saved as the Custom preset. */
import { useEffect, useState } from "react";
import { type AppSettings, OPPORTUNITY_STRATEGIES, type OpportunityStrategy, type PresetConfig, type Timeframe } from "@/lib/config";
import { MARKET_LABEL, MARKETS } from "@/lib/markets";
import { exchangeName } from "@/lib/stream/status";
import type { StatusResponse } from "@/lib/types";
import { useApi } from "@/lib/useApi";

type Presets = { active: string; activeConfig: PresetConfig; presets: Array<{ id: string; name: string; configuration: PresetConfig }> };
type Field = { label: string; help?: string; unit?: string; step?: number; min: number; max: number };

const WEIGHTS: Array<[keyof AppSettings["scoreWeights"], string]> = [
  ["mtf", "Timeframe alignment"],
  ["structure", "Structure and smart money"],
  ["momentum", "Momentum"],
  ["flow", "Volume and order flow"],
  ["entry", "Entry quality"],
  ["risk", "Risk and execution"],
];

const OPP_WEIGHTS: Array<[keyof AppSettings["opportunities"]["weights"], string]> = [["htf", "Higher timeframes"], ["structure", "Market structure"], ["momentum", "Momentum"], ["timing", "Entry timing"], ["risk", "Risk and volatility"]];
const OPP_STRATEGIES: Record<OpportunityStrategy, string> = {
  TREND: "Trend continuation", BREAKOUT: "Momentum breakout", PULLBACK: "Pullback in a trend", EARLY_REVERSAL: "Early reversal", STRUCTURE_SHIFT: "Structure shift",
  EMA_TREND: "EMA 20 crosses 50", MACD_SHIFT: "MACD shift", RSI_RECOVERY: "RSI recovery", SR_REACTION: "Support or resistance reaction", VOLATILITY: "Volatility expansion", RETEST: "Breakout and retest (failed its test)", RANGE_FADE: "Back into the range (failed its test)", RSI_DIVERGENCE: "RSI divergence (failed its test)", FVG_RETURN: "Return to a fair value gap (failed its test)",
};

const SOURCE: Record<string, { text: string; tone: string }> = {
  CONNECTED: { text: "In use", tone: "bull" },
  ACTIVE_FALLBACK: { text: "In use as backup", tone: "pending" },
  STANDBY: { text: "Standby", tone: "neutral" },
  DEGRADED: { text: "No live data", tone: "bear" },
  DISCONNECTED: { text: "Not reachable", tone: "bear" },
};

/** Which exchange is in use. There is nothing to choose: the app moves on by itself when one fails. */
function DataSources() {
  const { data, error } = useApi<StatusResponse>("/api/status", 15_000);
  return (
    <section className="panel p-4 sm:p-6 space-y-3" aria-label="Data sources">
      <div>
        <h2>Data sources</h2>
        <p className="text-muted max-w-[75ch]">
          Switching is automatic. When an exchange fails or gives no live price for a minute, the next one in this list takes over. Binance returns once it has worked for a while. Two exchanges are never mixed in one signal.
        </p>
      </div>
      {!data ? (
        <p className="text-muted">{error ?? "Loading…"}</p>
      ) : (
        <ol className="space-y-2">
          {data.provider.reports.map((r, i) => {
            const back = r.status === "CONNECTED" && r.id !== data.provider.active;
            const s = back ? { text: "Returning soon", tone: "pending" } : (SOURCE[r.status] ?? { text: r.status, tone: "neutral" });
            return (
              <li key={r.id} className="grid grid-cols-[1.5rem_1fr] gap-x-2">
                <span className="text-muted">{i + 1}</span>
                <span>
                  <strong className="font-semibold">{exchangeName(r.id)}</strong> <span className={`badge badge-${s.tone}`}>{s.text}</span>
                  {(r.status === "DEGRADED" || r.status === "DISCONNECTED" || back) && <span className="block text-note text-muted break-words">{r.detail}</span>}
                </span>
              </li>
            );
          })}
        </ol>
      )}
    </section>
  );
}

export function SettingsView() {
  const [settings, setSettings] = useState<(AppSettings & { telegramConfigured: boolean }) | null>(null);
  const [preset, setPreset] = useState<PresetConfig | null>(null);
  const [active, setActive] = useState("");
  const [names, setNames] = useState<Array<{ id: string; name: string }>>([]);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);

  const load = async () => {
    try {
      const [s, p] = await Promise.all([fetch("/api/settings", { cache: "no-store" }), fetch("/api/presets", { cache: "no-store" })]);
      const presets = (await p.json()) as Presets;
      setSettings((await s.json()) as AppSettings & { telegramConfigured: boolean });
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
  const restore = async (file: File) => {
    setBusy(true);
    const res = await fetch("/api/backup", { method: "POST", headers: { "content-type": "application/json" }, body: await file.text() });
    const j = (await res.json()) as { error?: string; added: number; known: number; invalid: number; settings: boolean; records: boolean };
    setMessage(
      res.ok
        ? { ok: true, text: `Restored ${j.added} signals. ${j.known} were already here${j.invalid ? `, ${j.invalid} could not be read` : ""}.${j.settings ? " Settings were restored too." : ""}${j.records ? " So were the panel, paper and learning records." : ""}` }
        : { ok: false, text: j.error ?? "Not restored." },
    );
    if (res.ok) await load();
    setBusy(false);
  };
  const scoreWeights = preset.scoreWeights ?? settings.scoreWeights;
  const total = WEIGHTS.reduce((a, [k]) => a + scoreWeights[k], 0);
  const setP = (patch: Partial<PresetConfig>) => setPreset({ ...preset, ...patch });
  const setS = (patch: Partial<AppSettings>) => setSettings({ ...settings, ...patch });
  const setR = (patch: Partial<AppSettings["risk"]>) => setS({ risk: { ...settings.risk, ...patch } });
  const setT = (patch: Partial<AppSettings["trader"]>) => setS({ trader: { ...settings.trader, ...patch } });
  const setA = (patch: Partial<AppSettings["agents"]>) => setS({ agents: { ...settings.agents, ...patch } });
  const opp = settings.opportunities;
  const setO = (patch: Partial<AppSettings["opportunities"]>) => setS({ opportunities: { ...opp, ...patch } });
  const oppTotal = OPP_WEIGHTS.reduce((a, [k]) => a + opp.weights[k], 0);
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
          const { minScore, minRiskReward, tpR, entryToleranceAtr, expiryCandles, slAtrBuffer, signalTimeframes } = preset;
          void send("/api/presets", "POST", { action: "edit", config: { minScore, minRiskReward, tpR, entryToleranceAtr, expiryCandles, slAtrBuffer, scoreWeights, signalTimeframes } }, "Trade rules saved as the Custom preset.");
        }}
      >
        <div className="flex flex-wrap items-end gap-3">
          <div className="flex-1 basis-72">
            <h2>Trade rules</h2>
            <p className="text-muted">Three presets run at the same time: Scalper on M15, Intraday on H1 and Swing on H4. Choose one here to see its rules. Changed values are saved as Custom, which then replaces the built-in preset on the timeframes ticked below.</p>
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
          <legend className="mb-2">Timeframes the Custom preset takes over</legend>
          <div className="flex flex-wrap gap-x-6 gap-y-2">
            {(["15m", "1h", "4h"] as Timeframe[]).map((t) => (
              <Check key={t} label={t} checked={preset.signalTimeframes.includes(t)} onChange={(on) => setP({ signalTimeframes: (["15m", "1h", "4h"] as Timeframe[]).filter((x) => (x === t ? on : preset.signalTimeframes.includes(x))) })} />
            ))}
          </div>
          <p className="text-note text-muted mt-1">A timeframe that is not ticked keeps its built-in preset. In tests 15m and 1h lost after costs, and 4h gained too little to rule out chance. None has a proven edge.</p>
        </fieldset>
        <fieldset>
          <legend className="mb-2">
            Score weights <span className={total === 100 ? "text-muted" : "bear"}>add up to {total}{total === 100 ? "" : ", must be 100"}</span>
          </legend>
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-x-4 gap-y-3">
            {WEIGHTS.map(([k, label]) => (
              <Num key={k} label={label} min={0} max={100} value={scoreWeights[k]} onChange={(v) => setP({ scoreWeights: { ...scoreWeights, [k]: v } })} />
            ))}
          </div>
        </fieldset>
        <button className="btn btn-primary" disabled={busy || total !== 100 || !preset.signalTimeframes.length}>
          Save trade rules
        </button>
      </form>

      <DataSources />

      <form
        className="panel p-4 sm:p-6 space-y-5"
        onSubmit={(e) => {
          e.preventDefault();
          const { confluence, universeSize, minTurnover24hUsd, feeRatePct, slippagePct, fundingReservePct, maxStopAtrMultiple, maxHoldBars, trailAtr, maxOpenPerSide, markets, maxMove24hPct, minListingDays } = settings;
          // Every listed pair is scanned, so the two numbers move together.
          void send("/api/settings", "PUT", { confluence, universeSize, maxPairsPerScan: universeSize, minTurnover24hUsd, feeRatePct, slippagePct, fundingReservePct, maxStopAtrMultiple, maxHoldBars, trailAtr, maxOpenPerSide, markets, maxMove24hPct, minListingDays }, "Settings saved.");
        }}
      >
        <h2>Signals, market and costs</h2>
        <div className="grid sm:grid-cols-2 gap-x-8 gap-y-4">
          <Num label="SMC signal stays valid for" unit="candles" min={0} max={20} value={settings.confluence.smcWindowBars} onChange={(v) => setC({ smcWindowBars: v })} />
          <Num label="Cipher B trigger stays valid for" unit="candles" min={0} max={50} value={settings.confluence.vmcWindowBars} onChange={(v) => setC({ vmcWindowBars: v })} />
          <Num label="Confirmations required" unit="of EMA200, MACD, ASI" min={0} max={3} value={settings.confluence.minConfirmations} onChange={(v) => setC({ minConfirmations: v })} />
          <Num label="Widest stop allowed" unit="ATR" min={0.5} max={20} step={0.1} value={settings.maxStopAtrMultiple} onChange={(v) => setS({ maxStopAtrMultiple: v })} />
          <Num label="Close a trade after" unit="candles" min={1} max={1000} value={settings.maxHoldBars} onChange={(v) => setS({ maxHoldBars: v })} />
          <Num label="Trailing stop after TP1" unit="ATR" help="0 sells the second half at TP2 and TP3 instead" min={0} max={20} step={0.5} value={settings.trailAtr} onChange={(v) => setS({ trailAtr: v })} />
          <Num label="Most paper positions in one direction" help="Coins move together, so five shorts are close to one large bet. Signals past it are still shown, marked as over the limit. 0 for no limit" min={0} max={100} value={settings.maxOpenPerSide} onChange={(v) => setS({ maxOpenPerSide: v })} />
          <fieldset>
            <legend className="mb-1">Markets to scan</legend>
            <div className="flex flex-wrap gap-x-6 gap-y-2">
              {MARKETS.map((m) => (
                <Check key={m} label={MARKET_LABEL[m]} checked={settings.markets[m]} onChange={(on) => setS({ markets: { ...settings.markets, [m]: on } })} />
              ))}
            </div>
          </fieldset>
          <Num label="No signals for pairs that moved more than" unit="% in 24 hours" help="After a jump this large price often snaps back. They are still analysed. 0 for no limit" min={0} max={1000} value={settings.maxMove24hPct} onChange={(v) => setS({ maxMove24hPct: v })} />
          <Num label="No signals for pairs listed in the last" unit="days" help="They are still analysed. Pionex does not give the date. 0 for no limit" min={0} max={365} value={settings.minListingDays} onChange={(v) => setS({ minListingDays: v })} />
          <Num label="Pairs to scan, most traded first" min={10} max={300} value={settings.universeSize} onChange={(v) => setS({ universeSize: v })} />
          <Num label="Minimum 24h volume" unit="USDT" min={0} max={1e10} step={100000} value={settings.minTurnover24hUsd} onChange={(v) => setS({ minTurnover24hUsd: v })} />
          <Num label="Fee per side" unit="%" help="An estimate. Check your own fee tier" min={0} max={1} step={0.005} value={settings.feeRatePct} onChange={(v) => setS({ feeRatePct: v })} />
          <Num label="Slippage per side" unit="%" min={0} max={1} step={0.005} value={settings.slippagePct} onChange={(v) => setS({ slippagePct: v })} />
          <Num label="Funding allowance per trade" unit="%" min={0} max={1} step={0.005} value={settings.fundingReservePct} onChange={(v) => setS({ fundingReservePct: v })} />
        </div>
        <button className="btn btn-primary" disabled={busy}>
          Save settings
        </button>
      </form>

      <form
        className="panel p-4 sm:p-6 space-y-5"
        onSubmit={(e) => {
          e.preventDefault();
          void send("/api/settings", "PUT", { opportunities: opp }, "Opportunity settings saved.");
        }}
      >
        <div>
          <h2>Opportunities A, B and C</h2>
          <p className="text-muted max-w-[75ch]">These decide what the board of M15, H1 and H4 shows. A score is measured on one scale for all three, so A, B and C start at the same points everywhere; the scale was set with the weights below as they were at first. They do not change the strict signals or the paper account. The test result on the list was measured with the values set at first; other values have not been tested.</p>
        </div>
        <Check label="Look for them" checked={opp.enabled} onChange={(on) => setO({ enabled: on })} />
        <div className="grid sm:grid-cols-2 gap-x-8 gap-y-4">
          <div className="grid grid-cols-3 gap-2">
            {(["A", "B", "C"] as const).map((k) => (
              <Num key={k} label={`${k} from`} unit="points" min={0} max={100} value={opp.grades[k]} onChange={(v) => setO({ grades: { ...opp.grades, [k]: v } })} />
            ))}
          </div>
          <Num label="Costs may take up to" unit="of the risk" help="0.1 is 10%. The stop is widened to meet it" min={0.02} max={0.3} step={0.01} value={opp.maxCostShare} onChange={(v) => setO({ maxCostShare: v })} />
          <Num label="Waits for its entry" unit="candles" help="Candles of its own timeframe: 4 is one hour on M15, four hours on H1 and sixteen on H4" min={1} max={50} value={opp.validityCandles} onChange={(v) => setO({ validityCandles: v })} />
          <Num label="Pause before the next on the same side" unit="candles" min={0} max={100} value={opp.cooldownCandles} onChange={(v) => setO({ cooldownCandles: v })} />
        </div>
        <fieldset>
          <legend className="mb-2">
            Weights <span className={oppTotal === 100 ? "text-muted" : "bear"}>add up to {oppTotal}{oppTotal === 100 ? "" : ", must be 100"}</span>
          </legend>
          <div className="grid grid-cols-2 sm:grid-cols-5 gap-x-4 gap-y-3">
            {OPP_WEIGHTS.map(([k, label]) => (
              <Num key={k} label={label} min={0} max={100} value={opp.weights[k]} onChange={(v) => setO({ weights: { ...opp.weights, [k]: v } })} />
            ))}
          </div>
        </fieldset>
        <fieldset>
          <legend className="mb-2">Strategies that may start one</legend>
          <div className="flex flex-wrap gap-x-6 gap-y-2">
            {OPPORTUNITY_STRATEGIES.map((k) => (
              <Check key={k} label={OPP_STRATEGIES[k]} checked={opp.strategies[k]} onChange={(on) => setO({ strategies: { ...opp.strategies, [k]: on } })} />
            ))}
          </div>
        </fieldset>
        <button className="btn btn-primary" disabled={busy || oppTotal !== 100}>
          Save opportunities
        </button>
      </form>

      <form
        className="panel p-4 sm:p-6 space-y-5"
        onSubmit={(e) => {
          e.preventDefault();
          void send("/api/settings", "PUT", { research: settings.research, risk: settings.risk, maxSpreadPct: settings.maxSpreadPct, agents: settings.agents, learning: settings.learning, operations: settings.operations }, "Risk and agent settings saved.");
        }}
      >
        <div>
          <h2>Risk, agents and learning</h2>
          <p className="text-muted max-w-[75ch]">These limits apply to the paper account. This application has no way to place a real order.</p>
        </div>
        <div className="grid sm:grid-cols-2 gap-x-8 gap-y-4">
          <Check label="Run research in the background" checked={settings.research.enabled} onChange={(on) => setS({ research: { ...settings.research, enabled: on } })} />
          <Num label="Pairs in each experiment" min={5} max={100} value={settings.research.pairs} onChange={(v) => setS({ research: { ...settings.research, pairs: v } })} />
          <Num label="Pause between two pieces of research" unit="seconds" min={15} max={3600} value={settings.research.unitSeconds} onChange={(v) => setS({ research: { ...settings.research, unitSeconds: v } })} />
          <Num label="Paper account" unit="USDT" min={100} max={1e8} step={100} value={settings.risk.paperEquity} onChange={(v) => setR({ paperEquity: v })} />
          <Num label="Risk per position" unit="% of the account" help="0.5 is the most this application allows" min={0.05} max={0.5} step={0.05} value={settings.risk.riskPerTradePct} onChange={(v) => setR({ riskPerTradePct: v })} />
          <Num label="Stop for the day after losing" unit="% of the account" min={0.5} max={20} step={0.5} value={settings.risk.dailyLossLimitPct} onChange={(v) => setR({ dailyLossLimitPct: v })} />
          <Num label="Most positions at once" min={1} max={50} value={settings.risk.maxConcurrent} onChange={(v) => setR({ maxConcurrent: v })} />
          <Num label="Most risk open at once" unit="% of the account" min={0.5} max={20} step={0.5} value={settings.risk.maxTotalRiskPct} onChange={(v) => setR({ maxTotalRiskPct: v })} />
          <Num label="Widest spread" unit="%" min={0.005} max={1} step={0.005} value={settings.maxSpreadPct} onChange={(v) => setS({ maxSpreadPct: v })} />
          <Num label="Thinnest order book" unit="USDT" help="Resting within 0.25% of the price on the thinner side" min={0} max={1e8} step={1000} value={settings.risk.minDepthUsd} onChange={(v) => setR({ minDepthUsd: v })} />
          <Num label="Claude budget per day" unit="USD" min={0} max={100} step={0.5} value={settings.agents.dailyBudgetUsd} onChange={(v) => setA({ dailyBudgetUsd: v })} />
          <Num label="Most debate rounds" min={1} max={3} value={settings.agents.maxDebateRounds} onChange={(v) => setA({ maxDebateRounds: v })} />
          <Num label="Closed trades before a proposal" min={10} max={1000} value={settings.learning.minTradesForProposal} onChange={(v) => setS({ learning: { ...settings.learning, minTradesForProposal: v } })} />
          <Check label="Let the agents work through their schedule" checked={settings.operations.enabled} onChange={(on) => setS({ operations: { ...settings.operations, enabled: on } })} />
          <Num label="Agents check the data every" unit="minutes" min={5} max={60} step={5} value={settings.operations.checkMinutes} onChange={(v) => setS({ operations: { ...settings.operations, checkMinutes: v } })} />
          <Num label="Agents sum up the market and the results every" unit="minutes" min={15} max={720} step={15} value={settings.operations.summaryMinutes} onChange={(v) => setS({ operations: { ...settings.operations, summaryMinutes: v } })} />
          <Check label="Let Claude review setups that pass every condition" checked={settings.agents.useClaude} onChange={(on) => setA({ useClaude: on })} />
        </div>
        <button className="btn btn-primary" disabled={busy}>
          Save risk and agents
        </button>
      </form>

      <form
        className="panel p-4 sm:p-6 space-y-5"
        onSubmit={(e) => {
          e.preventDefault();
          void send("/api/settings", "PUT", { trader: settings.trader }, "Trader Faez settings saved.");
        }}
      >
        <div>
          <h2>Trader Faez</h2>
          <p className="text-muted max-w-[75ch]">The simulated account on the Paper page. It never places a real order. A change applies to the next signal; trades already taken keep their size and entry.</p>
        </div>
        <Check label="Take new signals" checked={settings.trader.enabled} onChange={(on) => setT({ enabled: on })} />
        <div className="grid sm:grid-cols-2 gap-x-8 gap-y-4">
          <Num label="Risk per trade" unit="% of the balance" min={0.05} max={2} step={0.05} value={settings.trader.riskPct} onChange={(v) => setT({ riskPct: v })} />
          <Num label="Most trades at once" help="Waiting and open together, one for each pair" min={1} max={50} value={settings.trader.maxOpen} onChange={(v) => setT({ maxOpen: v })} />
          <Num label="Stop for the day after losing" unit="% of the balance" help="A day starts at 00:00 UTC, 8 AM in Malaysia. Trades already open go on" min={0.5} max={20} step={0.5} value={settings.trader.dailyLossPct} onChange={(v) => setT({ dailyLossPct: v })} />
          <Num label="Latest after the signal" unit="minutes" min={1} max={15} value={settings.trader.maxDelayMinutes} onChange={(v) => setT({ maxDelayMinutes: v })} />
          <Num label="First target at least" unit="times the costs away" help="The signal rules already ask for 10. 0 for no limit" min={0} max={100} step={0.5} value={settings.trader.minTargetCosts} onChange={(v) => setT({ minTargetCosts: v })} />
        </div>
        <button className="btn btn-primary" disabled={busy}>
          Save Trader Faez
        </button>
      </form>

      <form
        className="panel p-4 sm:p-6 space-y-5"
        onSubmit={(e) => {
          e.preventDefault();
          void send("/api/settings", "PUT", { alerts: settings.alerts }, "Alert settings saved.");
        }}
      >
        <div>
          <h2>Telegram alerts</h2>
          {settings.telegramConfigured ? (
            <p className="text-muted">Connected. New signals, exits and scan warnings are sent to your chat.</p>
          ) : (
            <ol className="text-muted list-decimal pl-5 space-y-1 max-w-[75ch]">
              <li>In Telegram, message @BotFather, send /newbot and copy the token it gives you.</li>
              <li>Send any message to your new bot, then message @userinfobot to read your own chat ID.</li>
              <li>On your host, add TELEGRAM_BOT_TOKEN and TELEGRAM_CHAT_ID as environment variables and restart. Never enter the token on this page.</li>
            </ol>
          )}
        </div>
        <div className="grid sm:grid-cols-2 gap-x-8 gap-y-4">
          <Num label="Warn when no scan has finished for" unit="minutes" help="0 for no warning" min={0} max={1440} value={settings.alerts.staleScanMinutes} onChange={(v) => setS({ alerts: { ...settings.alerts, staleScanMinutes: v } })} />
          <div className="space-y-2">
            <Check label="Record and send alerts" checked={settings.alerts.enabled} onChange={(on) => setS({ alerts: { ...settings.alerts, enabled: on } })} />
            <Check label="Send a backup file once a day" checked={settings.alerts.dailyBackup} onChange={(on) => setS({ alerts: { ...settings.alerts, dailyBackup: on } })} />
          </div>
        </div>
        <div className="flex flex-wrap gap-2">
          <button className="btn btn-primary" disabled={busy}>
            Save alerts
          </button>
          <button type="button" className="btn" disabled={busy || !settings.telegramConfigured} onClick={() => void send("/api/alerts", "POST", { test: true }, "Test message sent. Check Telegram.")}>
            Send test message
          </button>
        </div>
      </form>

      <section className="panel p-4 sm:p-6 space-y-4">
        <div>
          <h2>Backup</h2>
          <p className="text-muted max-w-[75ch]">
            Free databases expire. Keep a copy of your signals here, and restore it into a new one. Restoring only adds signals that are missing; it never changes recorded ones. Panel, paper and learning records are restored only into a database that has none.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <a className="btn btn-primary" href="/api/backup" download>
            Download backup
          </a>
          <label className="btn cursor-pointer focus-within:outline-2">
            Restore from file
            <input
              type="file"
              accept="application/json,.json"
              className="sr-only"
              disabled={busy}
              onChange={(e) => {
                const input = e.target;
                const file = input.files?.[0];
                if (file) void restore(file).finally(() => (input.value = ""));
              }}
            />
          </label>
        </div>
      </section>
    </div>
  );
}

function Check({ label, checked, onChange }: { label: string; checked: boolean; onChange: (on: boolean) => void }) {
  return (
    <label className="flex items-center gap-2">
      <input type="checkbox" checked={checked} onChange={(e) => onChange(e.target.checked)} />
      {label}
    </label>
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
      {help && <span className="block text-note text-muted mt-1">{help}</span>}
    </label>
  );
}
