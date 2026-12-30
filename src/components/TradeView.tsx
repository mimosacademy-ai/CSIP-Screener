"use client";

/** Plan and follow your own trades on live prices, with the reason for every check beside it. No order is ever placed. In Malay. */
import { useEffect, useState } from "react";
import dynamic from "next/dynamic";
import Link from "next/link";
import type { Direction } from "@/lib/config";
import { decimalsOf } from "@/lib/card";
import { evidenceMs } from "@/lib/evidence";
import { type Bar, type Check, type CheckState, openRisk, planChecks, type PlanInput, planOf, riskOf } from "@/lib/livetrade";
import { type LivePrice, startPriceStream, stateAt, stopPriceStream, usePrices, useStreamMeta } from "@/lib/stream/priceStore";
import { exchangeName, type FeedState } from "@/lib/stream/status";
import { useApi } from "@/lib/useApi";
import { useAccount } from "./account";
import { type RankedResponse, useClock } from "./DecisionCard";
import type { Line } from "./LiveChart";
import { ClosedTrades, OpenTrades } from "./OwnTrades";
import { useTrades } from "./trades";
import { price, signed } from "./ui";

const LiveChart = dynamic(() => import("./LiveChart").then((m) => m.LiveChart), { ssr: false, loading: () => <div className="live-chart" /> });

type Market = {
  provider: string; tickSize: number; stale: boolean; bars: Bar[]; ema: Array<{ time: number; value: number }>; ema200: number | null; atr: number | null;
  costPct: number; maxSpreadPct: number; spreadPct: number | null; fundingRate: number | null;
};
type Pairs = { rows: Array<{ symbol: string; priceChangePct24h: number | null }> };

const FRAMES = [["15m", "M15", 900_000], ["1h", "H1", 3_600_000], ["4h", "H4", 14_400_000]] as const;
/** The server confirms every price at least each ten seconds. Older than this is not good enough to trade on. */
const LIVE_MS = 15_000;
const FEED_MS: Record<FeedState, [string, string]> = {
  LIVE: ["bull", "Masa nyata"], "BACKUP ACTIVE": ["bull", "Masa nyata"], RECONNECTING: ["pending", "Menyambung"], "STALE DATA": ["bear", "Harga lama"], DISCONNECTED: ["bear", "Terputus"],
};
const coin = (symbol: string) => symbol.replace("USDT", "");
const usdt = (v: number) => `${v.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })} USDT`;

export function TradeView({ first }: { first: string }) {
  const [symbol, setSymbol] = useState(first);
  const [frame, setFrame] = useState<(typeof FRAMES)[number]>(FRAMES[0]);
  const [trades] = useTrades();
  const open = trades.filter((t) => t.exit === undefined);
  // Pairs with an open trade keep their price even after the scan has dropped them.
  const needed = [...new Set([symbol, ...open.map((t) => t.symbol)])].sort().join();
  useEffect(() => {
    startPriceStream(needed.split(","));
    return stopPriceStream;
  }, [needed]);

  const now = useClock();
  const meta = useStreamMeta();
  const prices = usePrices();
  const pairs = useApi<Pairs>("/api/pairs", 60_000);
  const market = useApi<Market>(`/api/trade/${symbol}?tf=${frame[0]}`, 20_000);
  const feed = stateAt(meta, now);
  const flowing = feed === "LIVE" || feed === "BACKUP ACTIVE";
  const quote = (s: string): LivePrice | null => {
    const p = prices.get(s);
    return p && flowing && !p.stale && now - p.updatedAt <= LIVE_MS ? p : null;
  };
  const live = quote(symbol);
  const last = prices.get(symbol);
  const m = market.data;
  const list = pairs.data?.rows ?? [];
  const change = list.find((r) => r.symbol === symbol)?.priceChangePct24h;
  const names = [...new Set([symbol, ...list.map((r) => r.symbol), ...open.map((t) => t.symbol)])];
  const [tone, label] = live ? FEED_MS[feed] : flowing ? FEED_MS["STALE DATA"] : FEED_MS[feed];

  return (
    <div className="page trade" lang="ms">
      <header>
          <h1>Ruang trade</h1>
          <p className="mt-2 max-w-[64ch] text-muted">
            Rancang di sini dengan harga sebenar, buat order di bursa anda sendiri, kemudian catat untuk ikut untung ruginya. App ini tidak membuat order dan tidak memberitahu bila patut beli atau jual.
          </p>
      </header>

      {open.length > 0 && <OpenTrades trades={open} quote={quote} onPick={setSymbol} />}

      <div>
        <section className="panel p-4" aria-label="Harga masa nyata">
          <div className="flex flex-wrap items-end gap-x-6 gap-y-3 mb-4">
            <label>
              <span className="block text-muted text-note mb-1">Pair</span>
              <select value={symbol} onChange={(e) => setSymbol(e.target.value)}>
                {names.map((s) => (
                  <option key={s} value={s}>
                    {coin(s)}/USDT
                  </option>
                ))}
              </select>
            </label>
            <div className="trade-price">
              <p className={live ? (live.direction === "UP" ? "bull" : live.direction === "DOWN" ? "bear" : "") : "text-muted"}>{price(last?.price)}</p>
              <p className="text-note text-muted">
                <span className={`badge badge-${tone}`}>
                  <span aria-hidden>●</span> {label}
                </span>{" "}
                {last && `${exchangeName(last.provider)} futures, ${Math.max(0, Math.round((now - last.updatedAt) / 1000))} saat lalu`}
              </p>
            </div>
            {change !== undefined && change !== null && (
              <p>
                <span className="block text-muted text-note mb-1">24 jam</span>
                <span className={change >= 0 ? "bull" : "bear"}>{signed(change, 2, "%")}</span>
              </p>
            )}
            <div className="flex gap-1 ml-auto" role="group" aria-label="Timeframe">
              {FRAMES.map((f) => (
                <button key={f[0]} className="btn screen" aria-pressed={f === frame} onClick={() => setFrame(f)}>
                  {f[1]}
                </button>
              ))}
            </div>
          </div>
          <Desk key={symbol} symbol={symbol} frame={frame} market={m} error={market.error} live={live} source={exchangeName(live?.provider)} openRiskUsdt={open.reduce((a, t) => a + openRisk(t), 0)} />
        </section>
      </div>

      <ClosedTrades trades={trades} />
    </div>
  );
}

/** Everything that belongs to one pair. It starts empty for the next one, so no level is carried to another coin. */
function Desk({ symbol, frame, market: m, error, live, source, openRiskUsdt }: { symbol: string; frame: (typeof FRAMES)[number]; market: Market | null; error: string | null; live: LivePrice | null; source: string; openRiskUsdt: number }) {
  const [trades, save] = useTrades();
  const [account, setAccount] = useAccount();
  const [direction, setDirection] = useState<Direction | null>(null);
  const [entryText, setEntry] = useState("");
  const [stopText, setStop] = useState("");
  const [targetText, setTarget] = useState("");
  const [saving, setSaving] = useState<{ fill: string; quantity: string } | null>(null);
  const [notice, setNotice] = useState("");

  const own = trades.filter((t) => t.exit === undefined && t.symbol === symbol);
  // Without a typed entry the plan follows the live price.
  const entry = entryText ? Number(entryText) : (live?.price ?? NaN);
  const stop = Number(stopText);
  const target = Number(targetText);
  // Candles and price must come from the same exchange before one is judged by the other.
  const same = m !== null && live !== null && m.provider === live.provider;
  const input: PlanInput = {
    live: live !== null, source, price: live?.price ?? null, direction, entry, stop, target, equity: account.equity, riskPct: account.riskPct, openRiskUsdt,
    costPct: m?.costPct ?? 0, atr: m && !m.stale ? m.atr : null, ema200: same && !m.stale ? m.ema200 : null, spreadPct: m?.spreadPct ?? null, maxSpreadPct: m?.maxSpreadPct ?? 0, fundingRate: m?.fundingRate ?? null,
  };
  // Costs come with the market data. Without them a size would look safer than it is.
  const plan = m ? planOf(input) : null;
  const checks = planChecks(input);
  const tick = m?.tickSize ?? 0;
  const example = () => {
    if (!m?.atr || !direction || !Number.isFinite(entry)) return;
    const sign = direction === "LONG" ? 1 : -1;
    const at = (v: number) => (Math.round(v / tick) * tick).toFixed(decimalsOf([tick]));
    setStop(at(entry - sign * 1.5 * m.atr));
    setTarget(at(entry + sign * 3 * m.atr));
  };
  const lines: Line[] = [
    ...own.flatMap((t): Line[] => [{ price: t.entry, tone: "entry", title: "Masuk saya" }, { price: t.stop, tone: "stop", title: "SL saya" }, { price: t.target, tone: "target", title: "Sasaran saya" }]),
    ...(entryText && entry > 0 ? [{ price: entry, tone: "entry", title: "Rancang masuk" } as const] : []),
    ...(stop > 0 ? [{ price: stop, tone: "stop", title: "Rancang SL" } as const] : []),
    ...(target > 0 ? [{ price: target, tone: "target", title: "Rancang sasaran" } as const] : []),
  ];

  const fill = Number(saving?.fill);
  const quantity = Number(saving?.quantity);
  // The fill can differ from the plan, so the levels are checked again around it.
  const fillOk = saving !== null && quantity > 0 && planOf({ ...input, entry: fill }) !== null;
  const record = (e: React.FormEvent) => {
    e.preventDefault();
    if (!fillOk || !direction || !m) return;
    const kept = save((all) => [...all, { id: crypto.randomUUID(), symbol, direction, entry: fill, stop, target, quantity, costPct: m.costPct, riskUsdt: riskOf(fill, stop, quantity, m.costPct), openedAt: Date.now() }]);
    setNotice(kept ? "Sudah dicatat. Lihat di bahagian Dagangan terbuka di atas." : "Browser ini tidak dapat menyimpan catatan.");
    if (!kept) return;
    setSaving(null);
    setEntry("");
    setStop("");
    setTarget("");
  };

  return (
    <>
      {m ? (
        <LiveChart key={frame[0]} bars={m.bars} ema={m.ema} price={same ? live.price : null} stepMs={frame[2]} tickSize={m.tickSize} lines={lines} />
      ) : (
        <div className="live-chart grid place-items-center text-muted">{error ? "Carta tidak dapat dibaca. Ia dicuba semula setiap 20 saat." : "Memuatkan carta…"}</div>
      )}
      <p className="text-note text-muted mt-2">
        Garis kuning ialah EMA200. Masa mengikut jam peranti anda.{m && (error || m.stale) ? " Carta ini belum dikemas kini." : ""}
      </p>

      <div className="desk">
        <section aria-labelledby="plan-title">
          <h2 id="plan-title">Rancangan saya</h2>
          <div className="flex gap-2 mt-3" role="group" aria-label="Arah">
            <button className="btn side-long flex-1" aria-pressed={direction === "LONG"} onClick={() => setDirection("LONG")}>
              ▲ Long (naik)
            </button>
            <button className="btn side-short flex-1" aria-pressed={direction === "SHORT"} onClick={() => setDirection("SHORT")}>
              ▼ Short (turun)
            </button>
          </div>
          <div className="plan-fields">
            <Field label="Masuk (kosong: ikut harga)" value={entryText} onChange={setEntry} placeholder={live ? String(live.price) : "Tiada harga hidup"} />
            <Field label="Stop loss" value={stopText} onChange={setStop} />
            <Field label="Sasaran" value={targetText} onChange={setTarget} />
            <Field label="Akaun, USDT" value={Number.isFinite(account.equity) ? String(account.equity) : ""} onChange={(v) => setAccount({ equity: v === "" ? NaN : Number(v) })} />
            <Field label="Risiko, %" value={Number.isFinite(account.riskPct) ? String(account.riskPct) : ""} onChange={(v) => setAccount({ riskPct: v === "" ? NaN : Number(v) })} />
          </div>
          <button className="btn mt-3" disabled={!direction || !m?.atr || !Number.isFinite(entry)} onClick={example}>
            Isi contoh jarak: SL 1.5 ATR, sasaran 3 ATR
          </button>

          {plan ? (
            <dl className="plan-result">
              <div>
                <dt>Saiz order</dt>
                <dd className="text-title">
                  {plan.size.quantity.toLocaleString("en-US", { maximumSignificantDigits: 4 })} {coin(symbol)}
                </dd>
                <dd className="text-muted">bernilai {usdt(plan.size.notional)}</dd>
              </div>
              <div>
                <dt>Jika kena stop loss</dt>
                <dd className="text-title bear">−{usdt(plan.size.lossAtStop)}</dd>
                <dd className="text-muted">boleh lebih jika harga melompat</dd>
              </div>
              <div>
                <dt>Jika kena sasaran</dt>
                <dd className={`text-title ${plan.rr > 0 ? "bull" : "bear"}`}>
                  {plan.rr > 0 ? "+" : "−"}
                  {usdt(Math.abs(plan.rr * plan.size.lossAtStop))}
                </dd>
                <dd className="text-muted">selepas anggaran kos</dd>
              </div>
            </dl>
          ) : (
            <p className="text-muted mt-4">Pilih arah, kemudian isi stop loss dan sasaran untuk melihat saiz order.</p>
          )}

          {plan && !saving && (
            <button className="btn btn-primary mt-4" onClick={() => (setNotice(""), setSaving({ fill: String(entry), quantity: String(Number(plan.size.quantity.toPrecision(4))) }))}>
              Saya sudah buka posisi ini di bursa
            </button>
          )}
          {saving && (
            <form onSubmit={record} className="panel-2 p-4 mt-4 opens">
              <p>Isi angka sebenar daripada bursa anda.</p>
              <div className="plan-fields">
                <Field label="Harga masuk sebenar" value={saving.fill} onChange={(v) => setSaving({ ...saving, fill: v })} />
                <Field label={`Saiz sebenar, ${coin(symbol)}`} value={saving.quantity} onChange={(v) => setSaving({ ...saving, quantity: v })} />
              </div>
              {!fillOk && <p className="pending mt-2">Harga masuk mesti berada antara stop loss dan sasaran, dan saiz mesti lebih daripada sifar.</p>}
              <div className="flex gap-2 mt-3">
                <button className="btn btn-primary" disabled={!fillOk}>
                  Simpan catatan
                </button>
                <button type="button" className="btn" onClick={() => setSaving(null)}>
                  Batal
                </button>
              </div>
            </form>
          )}
          <p role="status" className="mt-3">
            {notice}
          </p>
        </section>
        <Lessons checks={checks} symbol={symbol} />
      </div>
    </>
  );
}

const MARK: Record<CheckState, [string, string, string]> = { OK: ["✓", "bull", "Baik"], WARN: ["!", "pending", "Berhati-hati"], BAD: ["✕", "bear", "Bermasalah"], WAIT: ["○", "text-muted", "Belum diisi"] };

/** The learning side: each check reads the plan as it stands and explains why it matters. */
function Lessons({ checks, symbol }: { checks: Check[]; symbol: string }) {
  const signals = useApi<RankedResponse>("/api/ranked?status=OPEN", 30_000);
  const mine = (signals.data?.rows ?? []).filter((r) => r.published && r.symbol === symbol);
  const bad = checks.filter((c) => c.state === "BAD").length;
  const warn = checks.filter((c) => c.state === "WARN").length;
  const waiting = checks.some((c) => c.state === "WAIT");
  return (
    <section aria-labelledby="learn-title">
      <h2 id="learn-title">Belajar sambil trade</h2>
      <p className="mt-1 text-muted">
        {bad ? `${bad} perkara perlu dibetulkan sebelum masuk.` : warn ? `${warn} perkara perlu difikirkan semula.` : waiting ? "Semakan bergerak bersama rancangan dan harga. Tekan satu untuk tahu sebabnya." : "Semua semakan lulus. Maksudnya risiko terkawal, bukan dagangan ini akan untung."}
      </p>
      <ul className="checks">
        {checks.map((c) => (
          <li key={c.id}>
            <details>
              <summary>
                <span className={MARK[c.state][1]} role="img" aria-label={MARK[c.state][2]}>
                  {MARK[c.state][0]}
                </span>
                <span>
                  <strong>{c.title}</strong>
                  <span className="block text-muted">{c.now}</span>
                </span>
                <span className="turn" aria-hidden>
                  ▾
                </span>
              </summary>
              <p>{c.why}</p>
            </details>
          </li>
        ))}
      </ul>
      {mine.map((r) => (
        <p key={r.signalId} className="unproven mt-4">
          <strong>
            Ada isyarat latihan {r.direction === "LONG" ? "long" : "short"} untuk {coin(symbol)}. Belum terbukti untung.
          </strong>{" "}
          {evidenceMs(r.timeframe, r.strategyVersion)}
        </p>
      ))}
      <p className="mt-4">
        <Link className="link" href="/belajar">
          Maksud istilah dan cara membaca pasaran
        </Link>
      </p>
    </section>
  );
}

function Field({ label, value, onChange, placeholder }: { label: string; value: string; onChange: (v: string) => void; placeholder?: string }) {
  return (
    <label>
      <span className="block text-muted text-note mb-1">{label}</span>
      <input type="number" inputMode="decimal" step="any" min={0} value={value} placeholder={placeholder} onChange={(e) => onChange(e.target.value)} />
    </label>
  );
}
