# Fasa 13: Infrastruktur kos sifar

> **Kemas kini, 29 Disember 2026:** keperluan 24 jam telah digugurkan. Aplikasi kekal di Render percuma dan aktif apabila link dibuka, dengan pangkalan data di Aiven. Cadangan Supabase, pemantau luar dan ujian 24 jam di bawah tidak lagi dipakai. Lihat [PINDAH-DB.md](PINDAH-DB.md).

Tarikh: 29 Disember 2026. Cawangan: `claude/fasa-13-infra`. Tiada apa-apa di sini telah dideploy atau diubah pada pelayan live.

**Kesimpulan**

1. Punca utama sistem perlahan ialah kerja berulang pada pelayan 0.1 CPU, bukan WebSocket. Ini sudah dibaiki dalam kod.
2. Punca utama isyarat terlepas ialah pelayan tidur selepas 15 minit tanpa pelawat. Kod tidak boleh membaikinya.
3. Pangkalan data percuma Render tamat 30 hari selepas dicipta. Ini risiko paling mendesak.
4. Cadangan: kekalkan aplikasi di Render, pindahkan pangkalan data ke Supabase, dan pantau dari luar. Cloudflare Durable Objects ialah sasaran jangka panjang selepas disahkan pada akaun sebenar.

## Cara ukuran dibuat

Binaan produksi dijalankan dengan had 0.1 CPU dan 512 MB, sama seperti pelan percuma Render, dengan data hidup Pionex (22 pair, 4 timeframe). Pelayan live menunjukkan masa scan 6.8 hingga 12.3 saat, dan had ini menghasilkan 11.1 saat, jadi simulasi ini setara. Had ukuran:

- Binance dan Bybit tidak boleh dicapai dari mesin ujian, jadi beban WebSocket mereka tidak diulang di sini. Angka WebSocket datang daripada pelayan live.
- DB ujian berada pada mesin yang sama dan tidak dihadkan. DB live akan lebih perlahan.
- Setiap angka ialah satu atau beberapa larian, bukan purata jangka panjang.

## K. Audit prestasi

| # | Masalah | Bukti | Tahap | Status |
|---|---|---|---|---|
| 1 | Pelayan tidur | 12 scan dalam kira-kira 3 jam, sepatutnya 35. Mula semula pada 03:02, 04:05 dan 04:13 UTC | Kritikal | Perlu keputusan anda |
| 2 | DB percuma tamat tempoh | Dokumentasi Render: 30 hari, kemudian 14 hari tempoh ihsan, kemudian dipadam | Kritikal | Perlu keputusan anda |
| 3 | Semua indikator dikira semula setiap 5 minit walaupun tiada candle baharu | 1,171 ms CPU setiap scan, iaitu 11 saat pada 0.1 CPU | Tinggi | Dibaiki |
| 4 | 500 candle dibaca semula dari DB bagi setiap siri apabila satu candle ditutup | Kod `candles.ts`; berlaku pada saat isyarat dihasilkan | Tinggi | Dibaiki |
| 5 | Preset ditulis ke DB setiap kali tetapan dibaca | 246 penulisan dalam 35 saat dengan 5 pelawat | Tinggi | Dibaiki |
| 6 | Setiap tab menerima semua harga setiap saat | 204 KB/min, kira-kira 8.8 GB sebulan; had Render 5 GB | Tinggi | Dibaiki |
| 7 | Beban DB naik mengikut pelawat | 506 panggilan/min (1 pelawat), 1,418 (5 pelawat) | Tinggi | Dibaiki |
| 8 | Isyarat terbuka dibaca bersama semua buktinya setiap 15 saat, dan tetapan setiap 5 saat | 131 KB/min ketika tiada pelawat, 5.8 GB sebulan | Tinggi | Dibaiki |
| 9 | Butiran kontrak dimuat turun setiap scan | Permintaan besar yang jarang berubah | Sederhana | Dibaiki, setiap 10 minit |
| 10 | Tab tersembunyi terus polling | Tiada jeda dalam kod asal | Sederhana | Dibaiki |
| 11 | IP Render dikongsi dan pernah disekat Binance | HTTP 418 pada 29 Disember; Bybit mengambil alih | Sederhana | Failover sedia ada berfungsi; tiada pembaikan percuma yang pasti |
| 12 | Pertukaran exchange menimpa candle lama | Indeks unik candle tiada kolum exchange | Sederhana | SQL sedia dan diuji; belum dilaksanakan |
| 13 | Candle tidak pernah dibuang | 257 bait sebaris, kira-kira 357 MB setahun untuk 30 pair | Rendah | Perlu dasar simpanan sebelum setahun |

Diperiksa dan bukan punca:

- **WebSocket**: 294,622 mesej, 0 sambungan semula, 0 daripada 56 harga lapuk. Membaca satu mesej mengambil 0.47 mikrosaat.
- **Memori**: 93 hingga 239 MB daripada 512 MB.
- **Paparan halaman**: 0.7 saat pada muatan pertama, 0.1 hingga 0.2 saat selepas itu, sebelum pembaikan.

## L. Pelan percuma

Laman provider disekat dari mesin ini. Angka diambil daripada dokumentasi rasmi melalui repositori GitHub, Context7 dan carian. Semak semula sebelum mendaftar.

| Provider | Had percuma utama | Berjalan 24/7? | Kad | Keputusan |
|---|---|---|---|---|
| [Render web](https://render.com/docs/free) | 0.1 CPU, 512 MB, 750 jam, 5 GB keluar sebulan. Tidur selepas 15 minit | Hanya jika ada trafik | Tidak | Guna. Render menyatakan pelan ini bukan untuk produksi |
| [Render Postgres](https://render.com/docs/free) | 1 GB, tamat selepas 30 hari | Tidak | Tidak | Tolak untuk jangka panjang |
| [Supabase](https://supabase.com/pricing) | 500 MB, 5 GB keluar, dijeda selepas seminggu tidak aktif | Ya, selagi digunakan | Tidak disahkan | Guna untuk DB |
| [Cloudflare Durable Objects](https://developers.cloudflare.com/durable-objects/platform/pricing) | 100,000 permintaan, 13,000 GB-s, 100,000 baris ditulis sehari, 5 GB | Ya, melalui alarm | Tidak disahkan | Sasaran jangka panjang |
| [Cloudflare Workers sahaja](https://developers.cloudflare.com/workers/platform/limits) | 100,000 permintaan sehari, 10 ms CPU | Tidak | Tidak disahkan | Bukan pengganti enjin |
| Cloudflare Pages, D1, KV, R2 | Fail statik tanpa had; D1 500 MB setiap DB; KV 1,000 tulis sehari; R2 10 GB | Tidak berkenaan | Tidak disahkan | Pelengkap |
| [Oracle Always Free](https://docs.oracle.com/en-us/iaas/Content/FreeTier/freetier_topic-Always_Free_Resources.htm) | 2 OCPU Arm, 12 GB, 10 TB keluar | Ya | **Perlu** | Pilihan kedua. Boleh ditarik balik jika penggunaan rendah; kapasiti kerap habis |
| [Neon](https://neon.com/docs/introduction/plans) | 100 CU-jam, tidur selepas 5 minit | Tidak; enjin perlukan kira-kira 186 CU-jam | Tidak | Tolak |
| [Vercel Hobby](https://vercel.com/docs/plans/hobby) | Bukan komersial, cron sekali sehari | Tidak | Tidak | Tolak |
| [Netlify](https://www.netlify.com/pricing/) | 300 kredit, 20 kredit setiap GB | Tidak | Tidak | Tolak |
| [GitHub Actions](https://docs.github.com/en/actions) | Jadual minimum 5 minit, kerap lewat, berhenti selepas 60 hari tanpa aktiviti | Tidak | Tidak | Ujian dan CI sahaja. Terma melarang penggunaan sebagai aplikasi serverless |
| GitHub Pages | Fail statik, bukan untuk SaaS | Tidak | Tidak | Tolak |
| GCP e2-micro | Wilayah AS sahaja, 1 GB keluar | Ya | **Perlu** | Tolak; exchange menyekat AS |
| Koyeb | 512 MB, Frankfurt atau Washington | Tidak disahkan | Mungkin perlu | Tolak; maklumat bercanggah |
| Railway, Hugging Face Docker | Kredit percubaan atau pelan berbayar | - | - | Tolak; bukan percuma kekal |

Risiko caj: Render hanya mengenakan bayaran lebihan jika kad ditambah, jadi **jangan tambah kad**. Tanpa kad, perkhidmatan digantung apabila had dicapai.

Dua perkara yang tidak dapat disahkan daripada dokumentasi:

- Sama ada alarm Durable Object pelan percuma mendapat 30 saat CPU atau 10 ms. Dokumentasi menyebut lalai 30 saat, tetapi juga menyebut had sama seperti Workers.
- Sama ada Binance atau Bybit menerima IP Cloudflare. Beberapa laporan menunjukkan kedua-duanya menyekat pusat data.

## M. Perbandingan seni bina

Skor 1 hingga 5, lebih tinggi lebih baik. Skor ialah penilaian saya berdasarkan ukuran dan had di atas, bukan ukuran langsung.

- **A**: GitHub, Vercel, Supabase
- **B**: GitHub, Cloudflare Pages, Workers, Supabase
- **C**: GitHub, Cloudflare Pages, Workers dengan Durable Objects, D1
- **D**: GitHub, Supabase, Oracle Always Free
- **E**: Render sedia ada, kod dioptimumkan
- **E+**: E, dengan DB Supabase dan pemantau luar

| Kriteria | Wajaran | A | B | C | D | E | E+ |
|---|---|---|---|---|---|---|---|
| Masa nyata | 10 | 1 | 2 | 4 | 5 | 3 | 4 |
| WebSocket berterusan | 6 | 1 | 1 | 2 | 5 | 4 | 4 |
| 30 pair | 8 | 2 | 2 | 5 | 5 | 4 | 5 |
| M15/H1/H4/1D | 6 | 3 | 3 | 5 | 5 | 5 | 5 |
| Latency | 8 | 1 | 3 | 4 | 5 | 3 | 4 |
| Kebolehpercayaan | 12 | 2 | 3 | 3 | 3 | 2 | 3 |
| Prestasi DB | 5 | 4 | 3 | 4 | 3 | 3 | 3 |
| Penggunaan sumber | 5 | 3 | 2 | 4 | 5 | 3 | 3 |
| Kemudahan deploy | 6 | 4 | 3 | 2 | 2 | 5 | 4 |
| Penyelenggaraan | 5 | 4 | 3 | 3 | 2 | 4 | 4 |
| Kemampanan percuma | 10 | 2 | 4 | 5 | 3 | 1 | 3 |
| Risiko digantung | 8 | 3 | 4 | 4 | 2 | 2 | 3 |
| Skalabiliti | 3 | 3 | 4 | 4 | 4 | 2 | 2 |
| Keselamatan | 5 | 4 | 4 | 4 | 3 | 4 | 4 |
| Kebebasan vendor | 3 | 3 | 2 | 2 | 4 | 4 | 4 |
| **Jumlah (100)** | 100 | 48.6 | 57.6 | **75.4** | 74.6 | 61.6 | 73.6 |

| Jika wajaran berubah | A | B | C | D | E | E+ |
|---|---|---|---|---|---|---|
| Semua kriteria sama | 53.3 | 57.3 | 73.3 | 74.7 | 65.3 | 73.3 |
| Kemampanan percuma digandakan | 48.6 | 61.0 | 77.8 | 71.0 | 56.6 | 71.5 |
| Kemudahan digandakan | 51.7 | 57.8 | 72.8 | 71.2 | 64.5 | 74.2 |
| Masa nyata digandakan | 43.1 | 54.5 | 74.4 | 79.5 | 62.3 | 74.8 |

**C, D dan E+ hampir seri.** Pemenang berubah mengikut wajaran, jadi matriks ini tidak memutuskan antara ketiganya. A dan B jelas gugur kerana tiada tempat untuk enjin yang sentiasa berjalan. Faktor penentu ialah risiko perpindahan: E+ tidak memerlukan enjin ditulis semula, tidak memerlukan kad, dan boleh diundur dalam beberapa minit.

## N. Seni bina yang dicadangkan

```text
Binance (utama) ─┐  WebSocket harga, REST candle
Bybit (sandaran) ┴─> Render: enjin dan dashboard ──> Pelayar (perubahan harga sahaja)
                       │            ▲
                       ▼            │ semakan setiap 5 hingga 10 minit
                 Supabase Postgres  Pemantau luar (/api/health?scan=1)
```

- **Enjin** kekal satu proses. Harga masuk melalui WebSocket. Scan berjalan 5 saat selepas setiap 5 minit. Hanya siri yang mempunyai candle baharu dikira.
- **Exchange tidak dicampur.** Jika Binance gagal, semua candle, harga dan isyarat baharu datang daripada Bybit, dan halaman System menyatakannya. Volume dan harga Bybit sedikit berbeza, jadi isyarat boleh berbeza.
- **Pelayar** hanya memaparkan. Logik isyarat tidak dipindahkan ke pelayar kerana setiap pengguna boleh mendapat jawapan berbeza dan isyarat berhenti apabila tab ditutup.
- **Pemantau luar** memberi amaran apabila scan berhenti. Kesan sampingannya, pelayan tidak tidur.

**Risiko dasar yang anda perlu tahu:** saya tidak menemui larangan bertulis Render terhadap semakan berkala, tetapi seorang kakitangan Render pernah menyebut dalam forum lama bahawa mengekalkan pelayan percuma berjaga secara buatan ialah penyalahgunaan. Render juga boleh menggantung perkhidmatan percuma yang menjana trafik luar biasa tinggi. Satu servis 24/7 menggunakan 744 daripada 750 jam, jadi tiada ruang untuk servis kedua.

**Sasaran jangka panjang (C):** enjin dalam satu Durable Object yang bangun melalui alarm. Harga tick Bybit (kira-kira 230 mesej sesaat) tidak muat dalam pelan percuma, jadi reka bentuk ini menggunakan REST setiap kali candle ditutup, dan pelayar mengambil harga hidup terus daripada exchange untuk paparan sahaja.

## O. Model kapasiti

Diukur: 28 KB/min setiap pelawat (pelayar sebenar menerima kurang kerana pemampatan), 14 KB/min keluar dari DB dan 12 KB/min masuk ke DB tanpa pelawat, 54 KB ditulis setiap scan. Andaian tinggi 45 KB/min mewakili Bybit yang mengubah harga setiap 2 saat.

Trafik keluar Render sebulan, termasuk 0.95 GB ke DB luar (had 5 GB):

| Pengguna serentak | 4 jam sehari | 8 jam sehari | 24 jam sehari |
|---|---|---|---|
| 1 | 1.1 hingga 1.3 GB | 1.3 hingga 1.6 GB | 2.1 hingga 2.8 GB |
| 5 | 1.9 hingga 2.5 GB | 2.9 hingga 4.0 GB | 6.7 hingga 10.2 GB, **melebihi** |
| 20 | 4.8 hingga 7.1 GB, **hampir pasti melebihi** | 8.6 hingga 13.3 GB, **melebihi** | 24 hingga 38 GB, **melebihi** |

| Sumber | Penggunaan | Had | Muat? |
|---|---|---|---|
| Sambungan WebSocket ke exchange | 1, tidak bergantung pada bilangan pengguna | - | Ya |
| Mesej masuk | kira-kira 230 sesaat (Bybit, live) | - | Ya |
| CPU tanpa scan | 0.7% teras (1 pengguna), 2.2% (20 pengguna) | 10% | Ya |
| Memori | 101 MB (1 pengguna), 143 MB (20 pengguna) | 512 MB | Ya |
| Panggilan DB | 144/min untuk 1 dan untuk 20 pengguna | - | Ya |
| Trafik keluar DB | 0.6 GB tanpa pelawat, kira-kira 2.1 GB jika dibuka 8 jam sehari, 5.2 GB jika dibuka 24 jam | 5 GB (Supabase) | Ya, kecuali tab dibuka sepanjang masa |
| Storan candle | 3,810 baris sehari, 357 MB setahun | 500 MB | Kira-kira setahun |
| Scan | 288 sehari | - | Ya |
| Jam pelayan | 744 | 750 | Ya, satu servis sahaja |

Kesimpulan: pelan percuma sesuai untuk **1 hingga 5 pengguna**. Untuk 20 pengguna, tiada pilihan berasaskan Render percuma yang mencukupi; Cloudflare (trafik keluar tidak dikira) ialah laluannya. Tab tersembunyi kini berhenti menerima data, jadi jam sebenar biasanya lebih rendah.

## P. Pengoptimuman yang dilaksanakan

Pelayan lama dan baharu dijalankan serentak pada 0.1 CPU merentasi penutupan candle sebenar 05:15 UTC:

| Scan | Sebelum | Selepas |
|---|---|---|
| Candle M15 ditutup (05:15), scan yang menghasilkan isyarat | 8.8 saat | **4.2 saat** |
| Tiada candle baharu (05:05) | 5.9 saat | **0.4 saat** |
| Tiada candle baharu (05:10) | 5.1 saat | **0.3 saat** |
| Pertama selepas pelayan mula | 18.9 saat | 18.4 saat, tiada perubahan bermakna |

Ukuran berasingan, juga pada 0.1 CPU:

| Perkara | Sebelum | Selepas |
|---|---|---|
| CPU setiap scan tanpa candle baharu | 1,171 ms | 98 ms |
| Panggilan DB setiap scan | 113 | 25 |
| Panggilan DB seminit, 1 pelawat | 506 | 144 |
| Panggilan DB seminit, banyak pelawat | 1,418 (5 pelawat) | 144 (20 pelawat) |
| Data kepada setiap pelawat | 204 KB/min | 28 hingga 35 KB/min |
| Data keluar dari DB tanpa pelawat | 131 KB/min | 14 KB/min |

Satu larian selepas pembaikan mengambil 2.9 saat walaupun tiada candle baharu, kerana kira-kira 2,500 baris sejarah dibaca, sepadan dengan pair baharu yang masuk senarai. Itu dijangka.

Perubahan utama:

- Bacaan indikator digunakan semula hanya jika setiap nilai candle, exchange dan tetapan sama. Ujian membuktikan bacaan yang digunakan semula sama tepat dengan kiraan baharu pada 62 candle berturut-turut, dan perubahan sekecil 1 per bilion pada mana-mana nilai dikesan. **Logik strategi dan syarat isyarat tidak diubah.**
- Harga dihantar apabila berubah. Pair yang datanya terputus ditandakan lapuk serta-merta dan tidak boleh disegarkan oleh mesej lain.
- Satu bacaan DB untuk semua pelawat, dibuang serta-merta apabila scan tamat atau dagangan berubah.
- Halaman **System** baharu: liputan scan 24 jam, masa scan, latency isyarat, kegagalan permintaan, sambungan semula, umur harga, exchange yang digunakan, DB dan sejarah status. Data sama tersedia melalui MCP `get_system_health`, bersama hasil tugas terakhir 12 ejen berjadual (`scheduled`).

Ujian: 393 unit, 60 hujung ke hujung, 146 scanner dan 21 integrasi langsung, semuanya lulus. 35 ujian baharu.

### Sasaran 13.6

| Sasaran | Keputusan |
|---|---|
| Dashboard di bawah 3 saat | Tercapai apabila pelayan berjaga: 0.5 hingga 1.4 saat pada 0.1 CPU. **Tidak tercapai selepas tidur** (kira-kira 1 minit) |
| Interaksi cache di bawah 200 ms | Tercapai untuk 1 pengguna (median 11 ms, paling lama 166 ms). Tidak untuk 20 pengguna serentak (median 483 ms, paling lama 3.6 saat) |
| Isyarat di bawah 2 saat selepas pengesahan | **Tidak tercapai.** Scan bermula 5 saat selepas candle ditutup supaya exchange sempat menerbitkannya. Sasaran realistik: 15 saat; scan itu sendiri kini mengambil 4.2 saat |
| Dedupe 100% untuk ID sama | Tercapai melalui indeks unik DB dan ujian |
| Pengesanan data lapuk | Tercapai: 25 saat di pelayan, 30 saat di pelayar |
| 30 pair USDT perpetual | Tercapai di live. Ujian di sini 22 pair kerana Pionex |
| USD 0 | Ya |

### Bukti konsep Cloudflare (terasing, tidak dideploy)

(Kod ini telah dibuang daripada repo pada 30 Dis 2026; ia kekal dalam commit 97d2a97.) `poc/cloudflare` menjalankan enjin indikator yang sama dalam satu Durable Object secara setempat, dengan data Pionex sebenar.

- 120 siri (30 pair, 4 timeframe) dimuatkan dalam 3 kali bangun, 0 kegagalan, kira-kira 1 saat setiap satu.
- Pada jadual sebenar 5 minit, penutupan 05:00 dan 05:15 dikesan sendiri tanpa kegagalan (0.5 hingga 1.1 saat).
- 120 daripada 120 bacaan sepadan dengan Node. Beza terbesar ialah 7 per 10¹⁴ pada stochastic, akibat pembundaran.
- Data dan jadual kekal selepas proses dimatikan paksa.
- Kira-kira 8 ms CPU setiap siri. Satu kali bangun melebihi 10 ms, jadi reka bentuk ini **bergantung pada had 30 saat** yang belum disahkan.
- Anggaran 8,200 baris ditulis dan 432 GB-s sehari, jauh di bawah had.
- **Belum dibina**: penerbitan isyarat, pemantauan dagangan, dashboard, dan ujian Binance atau Bybit dari IP Cloudflare.

## Q. Migrasi dan undur

Setiap langkah perlu kelulusan anda. Pelayan sekarang kekal sehingga penggantinya disahkan.

**Langkah 1: deploy kod ini di Render.** Tiada perubahan skema DB. Semak halaman System selepas deploy. Undur: Render, Events, Rollback.

**Langkah 2: pindahkan DB ke Supabase sebelum Render memadamnya.**

1. Semak tarikh tamat DB di Render: buka `confluence-db`, tarikh tertera di bahagian atas.
2. Anda cipta projek Supabase percuma, wilayah Singapore. Jangan hantar kata laluan dalam chat.
3. Hentikan servis web supaya tiada penulisan, kemudian salin dengan alamat luar Render dan alamat *session pooler* Supabase:

```bash
pg_dump --format=custom --no-owner --no-acl "$RENDER_URL" -f confluence.dump
```

```bash
pg_restore --no-owner --no-acl --dbname "$SUPABASE_URL" confluence.dump
```

4. Bandingkan bilangan baris jadual `signals`, `paper_trades`, `signal_candidates` dan `candles`.
5. Tukar `DATABASE_URL` di Render dan mulakan servis. Semak `/system`.
6. Undur: kembalikan `DATABASE_URL` lama. DB lama tidak dipadam. Data yang ditulis selepas pertukaran perlu disalin balik jika undur.

**Langkah 3: pemantau luar.** Daftar di cron-job.org atau perkhidmatan setara, arahkan ke `/api/health?scan=1` setiap 10 minit. Undur: matikan pemantau.

**Langkah 4: ujian 24 jam.** Lulus jika liputan scan sekurang-kurangnya 95%, tiada isyarat lapuk ditunjukkan sebagai semasa, dan memori di bawah 400 MB. Ujian ini belum boleh dijalankan kerana pelayan masih tidur.

**Langkah 5: indeks candle mengikut exchange.** Diuji pada salinan DB (98,416 baris, 0.1 saat), belum dilaksanakan. Skema dalam `src/db/schema.ts` mesti diubah dalam deploy yang sama, jika tidak `db:push` akan mengembalikan indeks lama. Buat sandaran dahulu.

```sql
begin;
create unique index candles_provider_idx on candles (provider, symbol, tf, open_time_ms);
drop index candles_symbol_tf_open_idx;
commit;
```

**Langkah 6 (pilihan): sahkan Cloudflare.** Deploy PoC ke akaun percuma anda selama 24 jam untuk menjawab dua soalan terbuka di bahagian L. Teruskan ke C hanya jika kedua-duanya lulus.

## Hubungan dengan strategi

Kerja ini menjadikan data dan jadual lebih boleh dipercayai. Ia **tidak** menjadikan strategi lebih untung. Bukti terkini masih negatif: 210 dagangan M15, purata untung 0.90R dan purata rugi 1.11R. Liputan scan yang penuh diperlukan sebelum rekod dagangan simulasi boleh dipercayai untuk Fasa 2.
