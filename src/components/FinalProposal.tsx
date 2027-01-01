"use client";

/** The final proposal, in the operator's language: what every agent says, every setting beside what it would become, and one decision for each timeframe. */
import { useState } from "react";
import { AXIS_MS, FRAME_MS, valueMs } from "@/lib/ops/malay";
import type { Proposal } from "@/lib/ops/proposal";
import { type Json, send, useApi } from "@/lib/useApi";
import { STRATEGY } from "./Opportunities";
import { signed, tone, words } from "./ui";

type Data = Json<Proposal>;
type Frame = Data["frames"][number];
type Opinion = Frame["opinions"][number];
type Act = (action: "activate" | "reject", id: string) => Promise<void>;
const CONCLUSION: Record<Frame["conclusion"], [string, string]> = { READY: ["bull", "Menunggu kelulusan anda"], WATCHING: ["pending", "Calon masih dipantau"], KEEP: ["neutral", "Kekalkan tetapan sekarang"] };
const STANCE: Record<Opinion["stance"], [string, string]> = { FOR: ["bull", "Sokong tukar"], AGAINST: ["bear", "Jangan tukar lagi"], NOTE: ["neutral", "Maklumat"], NO_DATA: ["pending", "Tiada laporan"] };
const AGENT: Record<Opinion["agent"], string> = {
  CHIEF: "Ketua", DATA: "Data pasaran", REGIME: "Keadaan pasaran", TECHNICAL: "Teknikal dan skala", RESEARCHER: "Penyelidik strategi", SIGNALS: "Penjana isyarat", RISK: "Risiko",
  PERFORMANCE: "Prestasi", INVESTIGATOR: "Penyiasat kerugian", EVOLUTION: "Pencadang tetapan", VALIDATOR: "Pengesah bebas", RELIABILITY: "Kestabilan sistem",
};
const r3 = (v: number | null | undefined) => signed(v, 3, "R");
/** An exclusion, "strategy|market|side", in words. */
const SIDE_MS: Record<string, string> = { WITH: "ikut trend", AGAINST: "lawan trend", NONE: "tanpa trend" };
const pairing = (x: string) => { const [a, b, side] = x.split("|"); return [a === "*" ? "Semua strategi" : strategy(a), b === "*" ? "semua pasaran" : words(b).toLowerCase(), ...(SIDE_MS[side] ? [SIDE_MS[side]] : [])].join(", "); };
const strategy = (id: string) => STRATEGY.ms[id as keyof typeof STRATEGY.ms] ?? id;

export function FinalProposal() {
  const { data, error, reload } = useApi<Data>("/api/proposal", 60_000);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  if (!data) return <section id="cadangan" lang="ms"><h2>Cadangan akhir</h2><p className="text-muted">{error ?? "Memuatkan…"}</p></section>;
  const act: Act = async (action, id) => {
    setBusy(true);
    const problem = await send("/api/lab", { action, id, note: action === "activate" ? "Diluluskan daripada cadangan akhir" : "Ditolak daripada cadangan akhir" });
    setMessage(problem ? { ok: false, text: `Tidak berjaya: ${problem}` } : { ok: true, text: action === "activate" ? `${id} sedang digunakan. Tetapan sebelumnya disimpan dan boleh dipulihkan di Control center.` : `${id} ditolak. Tetapan sekarang kekal.` });
    await reload();
    setBusy(false);
  };
  return <ProposalView data={data} error={error} message={message} locked={busy || data.canOperate !== null} act={act} />;
}

export function ProposalView({ data, error, message, locked, act }: { data: Data; error: string | null; message: { ok: boolean; text: string } | null; locked: boolean; act: Act }) {
  const ready = data.frames.filter((f) => f.conclusion === "READY");
  return (
    <section id="cadangan" lang="ms" className="space-y-3">
      <h2>Cadangan akhir</h2>
      <p className="max-w-[90ch]">
        <strong>{ready.length ? `${ready.map((f) => FRAME_MS[f.tf]).join(" dan ")} menunggu kelulusan anda.` : "Tiada tetapan perlu diluluskan sekarang."}</strong>{" "}
        Ini rumusan penilaian semua 12 ejen. Tetapan tidak berubah selagi anda tidak meluluskannya.
      </p>
      {error && <p className="pending">Kemas kini terakhir gagal: {error}</p>}
      {message && <p role="status" className={message.ok ? "bull" : "bear"}>{message.text}</p>}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-3 items-start">
        {data.frames.map((f) => <Card key={f.tf} f={f} locked={locked} act={act} />)}
      </div>
      <p className="text-note text-muted max-w-[100ch]">H1 dan H4 sahaja, kerana M15 untuk kajian. Hasil ialah purata setiap isyarat selepas kos. 1R ialah jumlah yang dirisikokan pada satu isyarat.</p>
    </section>
  );
}

function Card({ f, locked, act }: { f: Frame; locked: boolean; act: Act }) {
  const [sure, setSure] = useState(false);
  const c = f.candidate, chief = f.opinions.find((o) => o.agent === "CHIEF"), others = f.opinions.filter((o) => o.agent !== "CHIEF");
  const said = (s: Opinion["stance"]) => others.filter((o) => o.stance === s).length;
  const changed = f.settings.filter((x) => x.changed), swapped = f.strategies.filter((x) => x.now !== x.next), { added, removed } = f.exclusions, skips = added.length + removed.length > 0;
  return (
    <article className="panel p-4 space-y-4">
      <div className="space-y-2">
        <h3 className="font-semibold">{FRAME_MS[f.tf]} <span className={`badge badge-${CONCLUSION[f.conclusion][0]}`}>{CONCLUSION[f.conclusion][1]}</span></h3>
        <p>{chief?.text}</p>
        {c?.forward && <p className="text-note text-muted">Pada candle baharu: {c.id} <span className={tone(c.forward.average)}>{r3(c.forward.average)}</span>, {f.runningId} <span className={tone(c.forward.running)}>{r3(c.forward.running)}</span>.</p>}
      </div>

      {c && (
        <div className="space-y-2">
          <h4 className="font-semibold">Yang akan berubah</h4>
          <ul className="space-y-1">
            {changed.map((x) => <li key={x.key}>{AXIS_MS[x.key].label}: {valueMs(x.key, x.now)} menjadi <strong>{valueMs(x.key, x.next)}</strong></li>)}
            {swapped.map((x) => <li key={x.id}>{strategy(x.id)}: <strong>{x.next ? "dihidupkan" : "dimatikan"}</strong></li>)}
            {skips && <li>Gabungan strategi dan pasaran yang dikecualikan: <strong>{added.length} ditambah, {removed.length} dibuang</strong><span className="block text-note text-muted">{[...added.map((x) => `+ ${pairing(x)}`), ...removed.map((x) => `− ${pairing(x)}`)].join("; ")}</span></li>}
            {!changed.length && !swapped.length && !skips && <li className="text-muted">Tiada perbezaan dengan tetapan sekarang.</li>}
          </ul>
          <div className="flex flex-wrap items-center gap-3">
            {sure ? (
              <>
                <button className="btn btn-primary" disabled={locked || !c.ready} onClick={() => { setSure(false); void act("activate", c.id); }}>Ya, ganti tetapan {FRAME_MS[f.tf]}</button>
                <button className="btn" onClick={() => setSure(false)}>Batal</button>
              </>
            ) : (
              <>
                <button className="btn btn-primary" disabled={locked || !c.ready} onClick={() => setSure(true)}>Luluskan {c.id}</button>
                <button className="btn" disabled={locked} onClick={() => void act("reject", c.id)}>Tolak</button>
              </>
            )}
            {c.others > 0 && <span className="text-note text-muted">{c.others} calon lain di Control center.</span>}
          </div>
        </div>
      )}

      <details>
        <summary className="cursor-pointer text-[var(--accent)]">Penilaian ejen: {said("FOR")} sokong tukar, {said("AGAINST")} jangan tukar lagi, {said("NOTE")} maklumat, {said("NO_DATA")} tiada laporan</summary>
        <dl className="mt-2 space-y-3">
          {others.map((o) => <div key={o.agent}><dt>{AGENT[o.agent]} <span className={`badge badge-${STANCE[o.stance][0]}`}>{STANCE[o.stance][1]}</span></dt><dd className="text-muted">{o.text}</dd></div>)}
        </dl>
      </details>

      <details>
        <summary className="cursor-pointer text-[var(--accent)]">Semua tetapan aktif dan skalanya</summary>
        <div className="overflow-x-auto mt-2" tabIndex={0}>
          <table className="grid-table">
            <thead><tr><th>Tetapan</th><th className="num">Sekarang</th>{c && <th className="num">Cadangan</th>}<th className="num">Dalam kod</th></tr></thead>
            <tbody>
              {f.settings.map((x) => (
                <tr key={x.key} className="align-top">
                  <td className="wrap">{AXIS_MS[x.key].label}<span className="block text-note text-muted">{AXIS_MS[x.key].group}. {x.key === "atClose" ? "Dua cara" : `Julat ujian ${valueMs(x.key, x.from)} hingga ${valueMs(x.key, x.to)}`}</span></td>
                  <td className={`num ${x.outside ? "bear" : ""}`}>{valueMs(x.key, x.now)}</td>
                  {c && <td className="num">{x.changed ? <strong>{valueMs(x.key, x.next)}</strong> : "Kekal"}</td>}
                  <td className="num">{valueMs(x.key, x.code)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <p className="mt-3">Strategi aktif: {f.strategies.filter((x) => x.now).map((x) => strategy(x.id)).join(", ")}.</p>
        <p className="text-note text-muted mt-1">{f.exclusions.now ? `${f.exclusions.now} gabungan strategi dan pasaran dikecualikan.` : "Tiada strategi dikecualikan mengikut keadaan pasaran."}</p>
      </details>
    </article>
  );
}
