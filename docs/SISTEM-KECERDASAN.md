# Sistem kecerdasan

Satu pelayan Next.js dan satu Postgres. Tiada perkhidmatan baharu, tiada kos baharu dan tiada order sebenar.

## Aliran

1. Scanner membaca candle yang sudah tutup. Setiap indikator dikira sekali untuk setiap carta.
2. `intel/regime.ts` menamakan regime. Ia bertukar hanya selepas tiga candle bersetuju, dan hanya menggunakan candle yang sudah tutup.
3. Peraturan yang diluluskan mencari setup. Panel menilai, dan Risk Guardian boleh menolak. Penolakan itu muktamad.
4. Snapshot menyimpan parameter, kos, sumber data dan regime bersama setiap calon.
5. Monitor mengikuti isyarat hingga tamat. Setiap isyarat yang tamat disemak dengan sepuluh soalan.
6. Penyelidikan berjalan antara scan, hanya jika dihidupkan. Ia menulis jadualnya sendiri dan boleh mencadangkan versi, tidak mengaktifkannya.

## Dua belas ejen

Ejen ialah kod bernama dengan satu tugas dan had tetap, bukan proses berasingan atau panggilan LLM. Senarai penuh, jadual dan hadnya ada dalam [projek/DAFTAR-EJEN.md](projek/DAFTAR-EJEN.md).

- **Giliran (`ops/queue.ts`).** Tugas disimpan dalam `agent_tasks`. Satu tempoh dirancang sekali. Tugas yang gagal dicuba tiga kali. Tugas yang pelayannya mati diambil semula selepas lima minit.
- **Jadual (`ops/clock.ts`).** Semakan setiap 15 minit, ringkasan setiap jam, siasatan setiap hari, perbandingan setiap minggu. Satu tugas pada satu masa, hanya di antara scan. Ubah atau matikan dalam Settings.
- **Cadangan akhir (`ops/proposal.ts`).** Bahagian pertama di halaman Research. Untuk H1 dan H4 ia merumuskan pendapat semua 12 ejen daripada laporan yang disimpan, menunjukkan setiap tetapan sekarang di sebelah cadangan, dan memberi satu kesimpulan: luluskan, terus pantau, atau kekalkan. Laporan yang gagal atau lama dikira "tiada laporan". Butang Luluskan menggunakan semakan yang sama seperti Control center (`promotionProblem`), jadi ia tidak boleh melangkau 28 hari, 100 trade atau kajian. Idea daripada isyarat live ditunjukkan, tetapi belum dihantar ke lab secara automatik.
- **Laporan mingguan (`ops/digest.ts`).** Ditulis setiap Isnin dan dipaparkan di halaman Research: hasil setiap timeframe, strategi paling lemah dan paling kuat di sebelah hasil sejarahnya, idea terbaik yang diuji, dan keputusan yang menunggu operator. Amaran dihantar sekali. Laporan hanya membaca; ia tidak mengubah tetapan. M15 tidak pernah meminta kelulusan.
- **Ingatan (`ops/memory.ts`).** Pemerhatian, hipotesis, keputusan ujian dan keputusan rasmi disimpan berasingan dalam `agent_memory`. Keputusan ujian tidak pernah ditulis semula.
- **Strategi (`engine/strategies.ts`).** 14 strategi, masing-masing dengan versi, andaian, entry, exit, regime dan julat parameter. Sepuluh berjalan. Empat hanya dalam makmal.

## Penyelidikan

- `ABLATION` menguji gabungan indikator, `OPTIMIZE` mencari nilai parameter, `SHADOW` membandingkan calon dengan peraturan aktif pada candle baharu (sekurang-kurangnya 28 hari dan 30 trade).
- 60% sejarah untuk mencari, 20% untuk memilih, 20% terakhir dibuka sekali bagi satu calon sahaja.
- Calon mesti lulus lapan semakan, termasuk 100 trade dalam bahagian terakhir, pembetulan bagi bilangan percubaan, masa masuk rawak dan kos 50% lebih tinggi.
- Satu kerja ialah satu pair. Hasil disimpan, jadi restart kehilangan paling banyak satu pair. Lease menghalang dua proses membuat kerja yang sama.
- Had: `research` dalam tetapan (pair, rehat antara kerja, kerja sehari, duty, cooldown). Ia berhenti apabila event loop lewat 400 ms atau memori melepasi 380 MB.
- Soalan yang sama tidak ditanya dua kali. Eksperimen yang gagal kekal dalam rekod.

## Makmal di luar pelayan

Pelayan percuma tidur apabila tiada pelawat, jadi kajian berat tidak boleh dijalankan di situ. GitHub Actions menjalankannya (`.github/workflows/lab.yml`), percuma untuk repositori awam.

| Bila | Kerja |
| --- | --- |
| Setiap hari, 14:23 waktu Malaysia | Diagnosis 90 hari terakhir, dan keputusan konfigurasi yang diperhatikan pada candle baharu |
| Setiap Ahad, 16:11 waktu Malaysia | Trial: idea daripada 90 hari terakhir dan setiap strategi secara berasingan, diuji pada tahun-tahun sebelum tempoh terkunci |
| 12 hari bulan, 15:41 waktu Malaysia | Kajian penuh M15, H1 dan H4 |

1. **Data.** Arkib rasmi Binance USD-M sejak Januari 2023, 50 pasangan paling aktif setiap bulan mengikut bulan sebelumnya. Pasangan yang sudah dinyahsenarai turut dikira.
2. **Diagnosis.** `lab/diagnose.ts` mengasingkan kerugian mengikut strategi, regime, arah, gred, volatiliti, jarak stop dan masa masuk, kemudian menulis idea yang boleh diuji.
3. **Carian.** 8 keluarga strategi, 60 titik rawak, idea daripada diagnosis, dan gabungan yang terbaik.
4. **Walk-forward.** Pilihan dibuat semula setiap enam bulan dengan data sebelumnya sahaja, untuk melihat sama ada cara memilih ini pernah membantu.
5. **Tempoh terkunci.** Enam bulan terakhir dibuka sekali bagi satu calon. Setiap kali tempoh yang sama dibuka lagi, syaratnya lebih ketat.
6. **Hasil.** Ditulis pada branch `lab`. Kerja itu tiada kunci ke pelayan, database atau bursa. Pelayan membacanya setiap tiga jam dan menyemak setiap nilai terhadap senarai yang dibenarkan.

Keputusan kajian: `VALIDATED` (untung selepas kos), `LOSES_LESS` (lebih baik daripada peraturan semasa, belum untung), `REJECTED`, `INSUFFICIENT`, atau `KEEP_CURRENT` (tiada yang layak membuka tempoh terkunci).

### Pemantauan aliran order

Kajian sumber baharu (31 Disember 2026) menguji funding, basis, open interest, aliran order dan kedudukan trader. Hanya aliran order berpotensi, dan ia belum terbukti: ia lulus pada 2025 hingga 2026 dan pada 2020 hingga 2021, tetapi gagal pada pair ke-51 hingga ke-100.

- `lab/flow.ts` merekod satu bakul sehari selepas kerja harian: long 10 pair yang paling banyak dibeli oleh taker selama tujuh hari, short 10 yang paling banyak dijual, dipegang tujuh hari. Kos 0.18% dan funding sebenar ditolak.
- Ia di atas kertas sahaja. Ia tidak memberi signal, tidak mengubah ranking dan tidak dibaca oleh pelayan.
- Hasilnya ada pada branch `lab`: `lab/FLOW.md` untuk dibaca, `lab/flow.json` untuk rekod penuh.
- Penilaian dibuat sekali, selepas 364 bakul tamat. Syaratnya ialah purata melebihi sifar dengan keyakinan sekurang-kurangnya 95%. Peraturannya dikunci: menukar satu nombor bermakna rekod baharu.
- Funding hanya diterbitkan selepas bulan berakhir, jadi hasil terbaharu bersifat sementara.

### Champion dan challenger

- Setiap timeframe mempunyai konfigurasi sendiri: `M15.0`, `H1.0` dan `H4.0` ialah peraturan dalam kod. Calon yang lulus menjadi `M15.1` dan seterusnya, dan hanya diperhatikan.
- Kelulusan perlu 28 hari dan 100 trade pada candle baharu, serta mendahului dalam 80% minggu yang disampel semula. Operator menekan **Approve and run**. Tiada siapa boleh melangkau syarat ini.
- Promosi automatik wujud tetapi **dimatikan**. Jika dihidupkan, ia hanya menerima `VALIDATED`.
- Rollback automatik **dihidupkan**: konfigurasi yang jelas lebih teruk daripada peraturan dalam kod digantikan semula, dan amaran dihantar.
- Konfigurasi mengubah isyarat bergred sahaja. Strategi ketat, akaun latihan, kos dan had risiko tidak boleh disentuh.
- Setiap isyarat menyimpan konfigurasi, regime dan nilai indikator semasa ia ditemui, dan rekod itu tidak diubah lagi.

### Lima ukuran berasingan

Butiran isyarat menunjukkan bukti teknikal, sejarah strategi, keadaan pasaran, kos dan kekuatan bukti secara berasingan. Sejarah mengubah ranking (paling banyak 8 mata) hanya jika ia membezakan trade kemudian dalam hampir semua tempoh. Kajian menilai semula perkara ini setiap bulan (`lab/past.ts`).

## Kelulusan

Hanya operator boleh meluluskan, mengaktifkan atau rollback versi (Learning Lab, dengan `APP_PASSWORD`). Sistem memberi nasihat rollback selepas 8 rugi berturut, kejatuhan 8R, atau purata negatif yang lebih teruk daripada versi asal selepas 15 trade.

## Rollback

1. Strategi: Learning Lab, butang rollback. Rekod trade kekal.
2. Ejen berjadual: Settings, nyahtanda "Let the agents work through their schedule". Scanner dan signal tidak terjejas.
   Penyelidikan: butang "Turn research off" pada `/intelligence`. Tiada kesan pada scanner.
3. Konfigurasi isyarat: butang "Roll back" di Control center, atau "Pause" untuk menolak hasil baharu. Untuk menghentikan kerja harian, buka tab Actions di GitHub dan pilih Disable workflow.
4. Aplikasi: dalam Render, pilih deploy sebelumnya dan Rollback, atau revert merge commit dalam GitHub.
5. Selepas rollback aplikasi, kod lama kembali mengimbas M15 sahaja. Gred tersimpan kekal 85/70/55, tetapi kod lama membaca skor mentah, jadi tukar gred kepada 75/66/58 di Settings. Tiada rekod isyarat atau trade yang berubah.
6. Database: jadual baharu (`research_experiments`, `research_units`, `agent_events`, `signal_configs`, `signal_config_events`, `lab_reports`, `agent_tasks`, `agent_memory`) dan tiga lajur dalam `signal_ledger` hanya ditambah. Kod lama tidak membacanya, jadi tiada apa perlu dipadam.

## Had

- Pelayan percuma tidur apabila tiada pelawat. Penyelidikan lama (`/intelligence`) hanya bergerak semasa ia berjaga. Makmal di atas tidak bergantung padanya.
- Makmal berjalan sekali sehari, bukan setiap saat. GitHub mematikan jadual selepas 60 hari tanpa aktiviti dalam repositori, dan Control center akan menunjukkan "No research for over three days".
- Eksperimen menggunakan bursa yang aktif ketika ia bermula, dan menunggu jika bursa bertukar.
- Paper record masih terlalu kecil untuk calibration (100 trade diperlukan).
