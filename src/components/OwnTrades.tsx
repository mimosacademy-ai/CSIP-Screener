"use client";

/** The trades the visitor opened on their exchange and noted here: what they are worth now, and what came of them. In Malay. */
import { useState } from "react";
import { openRisk, type OwnTrade, reached, resultAt, summary, tradesCsv } from "@/lib/livetrade";
import type { LivePrice } from "@/lib/stream/priceStore";
import { PriceRail } from "./PriceRail";
import { journalFile, mergeJournal, useTrades } from "./trades";
import { price, signed, tone } from "./ui";

const usdt = (v: number) => `${signed(v)} USDT`;
const coin = (symbol: string) => symbol.replace("USDT", "");
const when = (ms: number) => new Date(ms).toLocaleString("ms-MY", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
/** Fewer than this says almost nothing about a way of trading. */
const ENOUGH = 30;

const Unsaved = () => (
  <p role="alert" className="pending mb-3">
    Browser ini tidak dapat menyimpan catatan. Perubahan terakhir tidak disimpan.
  </p>
);

export function OpenTrades({ trades, quote, onPick }: { trades: OwnTrade[]; quote: (symbol: string) => LivePrice | null; onPick: (symbol: string) => void }) {
  const save = useTrades()[1];
  const [failed, setFailed] = useState(false);
  const change = (f: (list: OwnTrade[]) => OwnTrade[]) => setFailed(!save(f));
  return (
    <section aria-labelledby="open-title">
      <h2 id="open-title">Dagangan terbuka</h2>
      <p className="text-muted mt-1 mb-4 max-w-[72ch]">App ini tidak boleh menutup dagangan dan tidak memberi amaran apabila halaman ditutup, jadi pasang stop loss di bursa anda.</p>
      {failed && <Unsaved />}
      <div className="own-trades">
        {trades.map((t) => (
          <OpenTrade key={t.id} t={t} live={quote(t.symbol)} onPick={() => onPick(t.symbol)} onEdit={(p) => change((list) => list.map((x) => (x.id === t.id ? { ...x, ...p } : x)))} onDrop={() => change((list) => list.filter((x) => x.id !== t.id))} />
        ))}
      </div>
    </section>
  );
}

export function ClosedTrades({ trades }: { trades: OwnTrade[] }) {
  const save = useTrades()[1];
  const [failed, setFailed] = useState(false);
  const closed = trades.filter((t) => t.exit !== undefined).sort((a, b) => (b.closedAt ?? 0) - (a.closedAt ?? 0));
  const s = summary(closed);

  const [restored, setRestored] = useState("");
  const restore = async (file: File) => {
    // Inside the change, so that it merges with what is stored now and not with what the page last showed.
    const text = await file.text();
    let found: ReturnType<typeof mergeJournal> = null;
    const saved = save((list) => (found = mergeJournal(text, list))?.list ?? list);
    setFailed(!saved);
    const f = found as ReturnType<typeof mergeJournal>;
    setRestored(!saved ? "" : !f ? "Fail ini bukan salinan catatan dagangan." : `${f.added} dagangan ditambah.${f.refused ? ` ${f.refused} rosak dan tidak dibaca.` : ""}`);
  };
  const download = (body: string, type: string, name: string) => {
    const url = URL.createObjectURL(new Blob([body], { type }));
    const a = Object.assign(document.createElement("a"), { href: url, download: name });
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  return (
    <section aria-labelledby="own-title">
      <h2 id="own-title">Keputusan sebenar saya</h2>
      {failed && <Unsaved />}
      {closed.length === 0 ? (
        <p className="text-muted mt-1 max-w-[72ch]">Belum ada dagangan yang ditutup. Selepas anda membuka posisi di bursa, catat di Rancangan saya. Untung ruginya bergerak dengan harga masa nyata, dan keputusannya dikumpulkan di sini.</p>
      ) : (
        <>
          <p className="mt-1">
            {s.count} dagangan, {s.wins} untung. Jumlah <strong className={tone(s.usdt)}>{usdt(s.usdt)}</strong>, purata <strong className={tone(s.averageR)}>{signed(s.averageR, 2, "R")}</strong> setiap dagangan selepas anggaran kos.
          </p>
          {s.count < ENOUGH && <p className="text-muted mt-1">Belum cukup untuk dinilai. Tunggu sekurang-kurangnya {ENOUGH} dagangan sebelum membuat kesimpulan.</p>}
          <ul className="mt-3 border-t border-[var(--border)]">
            {closed.map((t) => {
              const r = resultAt(t, t.exit!);
              return (
                <li key={t.id} className="flex flex-wrap items-center gap-x-4 gap-y-1 py-2 border-b border-[var(--rule)]">
                  <span className="font-semibold">
                    {coin(t.symbol)} {t.direction === "LONG" ? "long" : "short"}
                  </span>
                  <span className={tone(r.usdt)}>
                    {usdt(r.usdt)}, {signed(r.r, 2, "R")}
                  </span>
                  <span className="text-muted">{when(t.closedAt ?? t.openedAt)}</span>
                  <Remove onDrop={() => setFailed(!save((list) => list.filter((x) => x.id !== t.id)))} name={`${coin(t.symbol)} yang sudah ditutup`} />
                  {t.lesson && <span className="basis-full">{t.lesson}</span>}
                </li>
              );
            })}
          </ul>
        </>
      )}
      {trades.length > 0 && (
        <>
          <p className="text-muted mt-4 max-w-[72ch]">Catatan disimpan dalam browser ini sahaja, dan hilang jika data browser dipadam. Muat turun salinan sekali-sekala. Salinan itu boleh dipulihkan di sini atau pada peranti lain.</p>
          <div className="flex flex-wrap gap-2 mt-3">
            <button className="btn" onClick={() => download(journalFile(trades), "application/json", "dagangan-saya.json")}>
              Muat turun salinan
            </button>
            <button className="btn" onClick={() => download(`\uFEFF${tradesCsv(trades)}`, "text/csv", "dagangan-saya.csv")}>
              Muat turun sebagai CSV
            </button>
          </div>
        </>
      )}
      <label className="btn mt-3 cursor-pointer focus-within:outline-2">
        Pulihkan daripada salinan
        <input
          type="file"
          accept="application/json,.json"
          className="sr-only"
          onChange={(e) => {
            const input = e.target;
            const file = input.files?.[0];
            if (file) void restore(file).finally(() => (input.value = ""));
          }}
        />
      </label>
      {restored && <p role="status" className="mt-2">{restored}</p>}
    </section>
  );
}

function OpenTrade({ t, live, onPick, onEdit, onDrop }: { t: OwnTrade; live: LivePrice | null; onPick: () => void; onEdit: (p: Partial<OwnTrade>) => void; onDrop: () => void }) {
  const [form, setForm] = useState<"STOP" | "CLOSE" | null>(null);
  const [value, setValue] = useState("");
  const [lesson, setLesson] = useState("");
  const r = live && resultAt(t, live.price);
  const hit = live && reached(t, live.price);
  const amount = Number(value);
  const ok = Number.isFinite(amount) && amount > 0;
  const long = t.direction === "LONG";
  const toggle = (next: "STOP" | "CLOSE") => {
    setForm(form === next ? null : next);
    setValue(next === "STOP" ? String(t.stop) : live ? String(live.price) : "");
  };
  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!ok) return;
    if (form === "STOP") onEdit({ stop: amount });
    else onEdit({ exit: amount, closedAt: Date.now(), ...(lesson.trim() ? { lesson: lesson.trim() } : {}) });
    setForm(null);
  };
  return (
    <article className="panel p-4 own-trade" aria-label={`${coin(t.symbol)} ${long ? "long" : "short"}`}>
      <header className="flex items-baseline justify-between gap-4">
        <button className="link text-lead font-semibold" onClick={onPick} title="Buka carta pair ini">
          {coin(t.symbol)}
        </button>
        <span className={long ? "bull" : "bear"}>{long ? "▲ Long" : "▼ Short"}</span>
      </header>
      <p className={`own-result ${r ? tone(r.usdt) : "text-muted"}`}>
        {r ? usdt(r.usdt) : "Tiada harga hidup"}
        {r && <small>{signed(r.r, 2, "R")}, selepas anggaran kos</small>}
      </p>
      {hit && (
        <p role="alert" className={hit === "STOP" ? "bear" : "bull"}>
          <strong>{hit === "STOP" ? "Harga sudah sampai stop loss." : "Harga sudah sampai sasaran."}</strong> Semak posisi di bursa anda sekarang.
        </p>
      )}
      {/* After the stop moved past the entry there is no line from loss to profit to draw. */}
      {(long ? t.stop < t.entry : t.stop > t.entry) && (
        <PriceRail stop={t.stop} zoneLow={t.entry} zoneHigh={t.entry} tp1={t.target} price={live?.price ?? null} live={live !== null} names={{ stop: "Stop loss", entry: "Masuk", target: "Sasaran" }} />
      )}
      <dl className="own-levels">
        <Pair k="Harga sekarang" v={price(live?.price)} />
        <Pair k="Masuk" v={price(t.entry)} />
        <Pair k="Stop loss" v={price(t.stop)} />
        <Pair k="Sasaran" v={price(t.target)} />
        <Pair k="Saiz" v={`${t.quantity.toLocaleString("en-US", { maximumSignificantDigits: 5 })} ${coin(t.symbol)}`} />
        <Pair k="Risiko tinggal" v={`${openRisk(t).toFixed(2)} USDT`} />
      </dl>
      <div className="flex flex-wrap gap-2">
        <button className="btn" aria-expanded={form === "CLOSE"} onClick={() => toggle("CLOSE")}>
          Catat penutupan
        </button>
        <button className="btn" aria-expanded={form === "STOP"} onClick={() => toggle("STOP")}>
          Ubah stop
        </button>
        <Remove onDrop={onDrop} name={coin(t.symbol)} />
      </div>
      {form && (
        <form onSubmit={submit} className="grid gap-3 opens">
          <label>
            <span className="block text-muted mb-1">{form === "STOP" ? "Stop loss baharu, seperti di bursa" : "Harga tutup sebenar di bursa"}</span>
            <input type="number" step="any" min={0} required value={value} onChange={(e) => setValue(e.target.value)} className="w-full" />
          </label>
          {form === "STOP" && ok && (long ? amount < t.stop : amount > t.stop) && <p className="pending">Stop ini lebih jauh daripada tadi, jadi kerugian boleh menjadi lebih besar daripada rancangan asal.</p>}
          {form === "CLOSE" && (
            <label>
              <span className="block text-muted mb-1">Apa yang saya belajar? (tidak wajib)</span>
              <input value={lesson} maxLength={300} onChange={(e) => setLesson(e.target.value)} className="w-full" />
            </label>
          )}
          <button className="btn btn-primary" disabled={!ok}>
            Simpan
          </button>
        </form>
      )}
    </article>
  );
}

/** A record of real money goes only after a second press. */
function Remove({ onDrop, name }: { onDrop: () => void; name: string }) {
  const [sure, setSure] = useState(false);
  return (
    <button className="btn" aria-label={`${sure ? "Sahkan padam" : "Padam"} catatan ${name}`} onClick={() => (sure ? onDrop() : setSure(true))} onBlur={() => setSure(false)}>
      {sure ? "Pasti padam?" : "Padam"}
    </button>
  );
}

function Pair({ k, v }: { k: string; v: string }) {
  return (
    <div>
      <dt>{k}</dt>
      <dd>{v}</dd>
    </div>
  );
}
