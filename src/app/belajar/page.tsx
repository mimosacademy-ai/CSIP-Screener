import type { Metadata } from "next";
import Link from "next/link";
import { EVIDENCE, LONGER_EVIDENCE } from "@/lib/evidence";
import { GLOSSARY } from "@/lib/glossary";

export const metadata: Metadata = {
  title: "Belajar cara membaca isyarat crypto",
  description: "Lima langkah membaca satu isyarat, contoh kiraan risiko, maksud istilah dan keputusan ujian strategi ini, termasuk ruginya.",
};

const r = (v: number) => `${v > 0 ? "+" : "−"}${Math.abs(v).toFixed(2)}R`;
const BULAN = ["Jan", "Feb", "Mac", "Apr", "Mei", "Jun", "Jul", "Ogos", "Sep", "Okt", "Nov", "Dis"];
const date = (iso: string) => {
  const [y, m, d] = iso.split("-").map(Number);
  return `${d} ${BULAN[m - 1]} ${y}`;
};

export default function Page() {
  const e = EVIDENCE;
  return (
    <div className="page course" lang="ms">
      <div className="lesson">
        <h1>Cara membaca isyarat</h1>
        <p className="mt-2">Isyarat ialah satu rancangan: di mana masuk, di mana keluar jika salah, dan di mana ambil untung. Ia bukan ramalan yang pasti.</p>
      </div>

      <section className="lesson">
        <h2>Lima langkah pada setiap kad</h2>
        <ol>
          <li>Lihat arah. Long bermaksud jangka naik, short bermaksud jangka turun.</li>
          <li>Semak sama ada harga berada dalam zon masuk. Jika harga sudah lari, langkau. Jangan kejar.</li>
          <li>Lihat stop loss dahulu, sebelum melihat untung. Itu jumlah yang anda boleh hilang.</li>
          <li>Baca bahagian yang menyokong dan yang perlu berhati-hati.</li>
          <li>Catat dalam akaun latihan, kemudian semak hasilnya selepas dagangan tamat.</li>
        </ol>
      </section>

      <section className="lesson">
        <h2>Contoh kiraan risiko</h2>
        <p>
          Akaun latihan 1,000 USDT dengan risiko 0.5% bermaksud anda risikokan 5 USDT. Jika harga masuk 100 dan stop loss 98, jarak stop ialah 2. Tanpa kos, saiznya 5 ÷ 2 = 2.5 unit, bernilai 250 USDT. Kos menjadikan saiz sebenar lebih kecil sedikit, dan
          kad isyarat sudah mengiranya untuk anda.
        </p>
      </section>

      <section className="lesson sheet" id="ujian">
        <h2>Keputusan ujian strategi ini</h2>
        <p>
          Kami uji strategi pada {e.pairs} pasangan dengan carta 15 minit, dari {date(e.from)} hingga {date(e.to)}.
        </p>
        <dl className="terms mt-2">
          <div>
            <dt>Dagangan diuji</dt>
            <dd>{e.trades.toLocaleString("en-US")}</dd>
          </div>
          <div>
            <dt>Dagangan untung</dt>
            <dd>{e.winRatePct}%</dd>
          </div>
          <div>
            <dt>Purata sebelum kos</dt>
            <dd>{r(e.beforeCostsR)} setiap dagangan, hampir sifar</dd>
          </div>
          <div>
            <dt>Purata selepas kos</dt>
            <dd>
              <span className="loss">{r(e.averageR)}</span> setiap dagangan (julat {r(e.range[0])} hingga {r(e.range[1])})
            </dd>
          </div>
          <div>
            <dt>Masuk pada masa rawak</dt>
            <dd>{r(e.randomR)} setiap dagangan, hampir sama</dd>
          </div>
        </dl>
        <p className="mt-3">Isyarat yang keluar sekarang menggunakan carta 1 jam dan 4 jam. Peraturan yang sama juga diuji di sana, dan kedua-duanya belum lulus:</p>
        <dl className="terms mt-2">
          {LONGER_EVIDENCE.map((l) => (
            <div key={l.timeframe}>
              <dt>Carta {l.timeframe === "1h" ? "1 jam" : "4 jam"}</dt>
              <dd>
                {r(l.averageR)} setiap dagangan dalam {l.trades.toLocaleString("en-US")} dagangan, {l.note}
              </dd>
            </div>
          ))}
        </dl>
        <p className="mt-3">
          Maksudnya, syarat yang nampak lengkap pada carta belum tentu memberi kelebihan. Kos sahaja sudah cukup untuk menjadikannya rugi. Tujuh cara lain juga sudah diuji dan tiada yang lulus.
        </p>
      </section>

      <section className="lesson">
        <h2>Maksud istilah</h2>
        <dl className="terms">
          {GLOSSARY.map((t) => (
            <div key={t.word}>
              <dt>{t.word}</dt>
              <dd>{t.meaning}</dd>
            </div>
          ))}
        </dl>
      </section>

      <p>
        <Link className="link" href="/">
          Kembali ke isyarat
        </Link>
      </p>
    </div>
  );
}
