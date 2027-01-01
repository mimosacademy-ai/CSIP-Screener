"use client";

/** The weekly report, in the operator's language: per timeframe the problem, its evidence live and on history, and the decision that is needed. */
import type { WeeklyDigest } from "@/lib/ops/digest";
import { FRAME_MS, IDEA_MS } from "@/lib/ops/malay";
import { type Json, useApi } from "@/lib/useApi";
import { STRATEGY } from "./Opportunities";
import { signed, tone } from "./ui";

type Data = Json<WeeklyDigest>;
type Frame = Data["digest"][number];
type Strategy = NonNullable<Frame["weakest"]>;
const VERDICT: Record<Frame["verdict"], [string, string]> = { LOSES: ["bear", "Rugi"], WINS: ["bull", "Untung"], UNPROVEN: ["neutral", "Belum terbukti"], TOO_FEW: ["pending", "Data belum cukup"] };
const PAST: Record<Strategy["history"], string> = {
  AGREES: "Sejarah bersetuju", OPPOSITE: "Sejarah bercanggah, jadi jangan bertindak atas hasil live", UNCLEAR: "Belum cukup jelas untuk bertindak. Sejarah", NOT_TESTED: "Belum diuji pada sejarah",
};
const r3 = (v: number | null | undefined) => signed(v, 3, "R");
const NONE = "Belum ada strategi dengan 100 isyarat.";
const pct = (v: number | null) => (v === null ? "–" : `${(v * 100).toFixed(1)}%`);
const count = (n: number) => n.toLocaleString("en-US");
const date = (ms: number) => new Date(ms).toLocaleDateString("ms-MY", { day: "numeric", month: "short", year: "numeric", timeZone: "Asia/Kuala_Lumpur" });
const strategy = (id: string) => STRATEGY.ms[id as keyof typeof STRATEGY.ms] ?? id;

export function WeeklyReport() {
  const { data, error } = useApi<Data>("/api/weekly", 300_000);
  if (!data) return <section id="weekly" lang="ms"><h2>Laporan mingguan</h2><p className="text-muted">{error ?? "Memuatkan…"}</p></section>;
  return <Report data={data} />;
}

export function Report({ data }: { data: Data }) {
  const ready = data.digest.flatMap((f) => f.ready);
  return (
    <section id="weekly" lang="ms" className="space-y-3">
      <h2>Laporan mingguan</h2>
      <p className="max-w-[90ch]">
        <strong>{ready.length ? `${ready.length} preset menunggu keputusan anda.` : "Tiada keputusan diperlukan."}</strong>{" "}
        {data.stored ? `Minggu ${date(data.from)} hingga ${date(data.to - 1)}.` : "Laporan pertama ditulis pada hari Isnin. Ini pratonton bagi tujuh hari terakhir."} Laporan ini tidak mengubah tetapan.
      </p>
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-3 items-start">
        {data.digest.map((f) => <Card key={f.tf} f={f} />)}
      </div>
      <p className="text-note text-muted max-w-[100ch]">Semua hasil ialah purata setiap isyarat selepas kos. 1R ialah jumlah yang dirisikokan pada satu isyarat. Strategi dengan kurang daripada 100 isyarat tidak dinilai.</p>
    </section>
  );
}

function Card({ f }: { f: Frame }) {
  return (
    <article className="panel p-4 space-y-3">
      <h3 className="font-semibold">{FRAME_MS[f.tf]}{f.tf === "15m" && <span className="text-note text-muted"> kajian sahaja</span>} <span className={`badge badge-${VERDICT[f.verdict][0]}`}>{VERDICT[f.verdict][1]}</span></h3>
      <p>
        <span className={tone(f.average)}>{r3(f.average)}</span>, {pct(f.winRate)} menang daripada {count(f.trades)} isyarat.
        <span className="block text-note text-muted">{f.week.trades ? `Minggu ini ${r3(f.week.average)} daripada ${count(f.week.trades)} isyarat.` : "Tiada isyarat tamat minggu ini."}</span>
      </p>
      <dl className="space-y-3">
        <Line k="Paling lemah">{f.weakest ? <Evidence x={f.weakest} /> : f.judged ? "Tiada strategi yang rugi." : NONE}</Line>
        <Line k="Paling kuat">{f.strongest ? <Evidence x={f.strongest} /> : f.judged ? "Tiada strategi yang untung." : NONE}</Line>
        <Line k="Idea terbaik yang diuji">
          {f.idea ? <>{f.idea.kind === "STRATEGY" && f.idea.group ? `Guna ${strategy(f.idea.group)} sahaja` : IDEA_MS[f.idea.text] ?? <span lang="en">{f.idea.text}</span>}<span className="block text-note text-muted">{r3(f.idea.average)} berbanding {r3(f.idea.running)} bagi peraturan asal, daripada {count(f.idea.trades)} trade sejarah. {f.idea.profitable ? "Untung pada sejarah, perlu kajian penuh." : f.idea.average < 0 ? "Kurang rugi, belum untung." : "Lebih baik, tetapi untung belum pasti."}</span></> : "Belum ada perubahan yang lebih baik daripada peraturan asal."}
        </Line>
        <Line k="Keputusan anda">
          {f.ready.length ? f.ready.map((c) => <span key={c.id} className="block"><strong>{c.id}</strong> sedia menggantikan {c.against}: {r3(c.forward?.average)} berbanding {r3(c.forward?.running)} daripada {count(c.forward?.trades ?? 0)} trade baharu. <a className="link" href="#cadangan">Lulus atau tolak</a></span>)
            : f.tf === "15m" ? "Tiada. M15 untuk kajian sahaja." : f.watched ? `Tiada. ${f.watched} calon masih dipantau.` : "Tiada minggu ini."}
        </Line>
      </dl>
    </article>
  );
}

const Line = ({ k, children }: { k: string; children: React.ReactNode }) => <div><dt className="text-note text-muted">{k}</dt><dd>{children}</dd></div>;
const Evidence = ({ x }: { x: Strategy }) => (
  <>
    {strategy(x.id)}: <span className={tone(x.average)}>{r3(x.average)}</span>, {count(x.trades)} isyarat
    <span className="block text-note text-muted">{PAST[x.history]}{x.past ? `: ${r3(x.past.average)} daripada ${count(x.past.trades)} trade.` : "."}</span>
  </>
);
