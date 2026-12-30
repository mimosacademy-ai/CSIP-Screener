# Sistem kecerdasan

Satu pelayan Next.js dan satu Postgres. Tiada perkhidmatan baharu, tiada kos baharu dan tiada order sebenar.

## Aliran

1. Scanner membaca candle yang sudah tutup. Setiap indikator dikira sekali untuk setiap carta.
2. `intel/regime.ts` menamakan regime. Ia bertukar hanya selepas tiga candle bersetuju, dan hanya menggunakan candle yang sudah tutup.
3. Peraturan yang diluluskan mencari setup. Panel menilai, dan Risk Guardian boleh menolak. Penolakan itu muktamad.
4. Snapshot menyimpan parameter, kos, sumber data dan regime bersama setiap calon.
5. Monitor mengikuti isyarat hingga tamat. Setiap isyarat yang tamat disemak dengan sepuluh soalan.
6. Penyelidikan berjalan antara scan, hanya jika dihidupkan. Ia menulis jadualnya sendiri dan boleh mencadangkan versi, tidak mengaktifkannya.

## Sembilan peranan

Peranan ialah kod sedia ada yang bernama, bukan proses atau panggilan LLM. Senarai sebenar ada dalam `intel/orchestrator.ts`.

| Peranan | Tugas | Tidak boleh |
| --- | --- | --- |
| Market Intelligence | Regime, breadth, keadaan Bitcoin | Menapis isyarat |
| Signal Hunter | Mencari setup dengan peraturan aktif | Mengubah peraturan |
| Indicator Optimizer | Menguji 23 parameter berhad pada sejarah | Menulis tetapan |
| Strategy Researcher | Mengukur sumbangan setiap indikator (17 gabungan) | Menerbitkan isyarat |
| Backtesting and Validation | Menilai pada data yang tidak memilih calon | Meluluskan versi |
| Signal Quality Analyst | Memisahkan skor, statistik, entry, risiko dan data | Menggabungkannya menjadi satu nombor |
| Risk Guardian | Had keras dan veto | Diatasi oleh ejen lain |
| Performance and Learning | Semakan, corak, calibration | Mengubah peraturan daripada satu trade |
| Chief Orchestrator | Event, giliran, beban pelayan | Mengaktifkan strategi |

## Penyelidikan

- `ABLATION` menguji gabungan indikator, `OPTIMIZE` mencari nilai parameter, `SHADOW` membandingkan calon dengan peraturan aktif pada candle baharu (sekurang-kurangnya 28 hari dan 30 trade).
- 60% sejarah untuk mencari, 20% untuk memilih, 20% terakhir dibuka sekali bagi satu calon sahaja.
- Calon mesti lulus lapan semakan, termasuk 100 trade dalam bahagian terakhir, pembetulan bagi bilangan percubaan, masa masuk rawak dan kos 50% lebih tinggi.
- Satu kerja ialah satu pair. Hasil disimpan, jadi restart kehilangan paling banyak satu pair. Lease menghalang dua proses membuat kerja yang sama.
- Had: `research` dalam tetapan (pair, rehat antara kerja, kerja sehari, duty, cooldown). Ia berhenti apabila event loop lewat 400 ms atau memori melepasi 380 MB.
- Soalan yang sama tidak ditanya dua kali. Eksperimen yang gagal kekal dalam rekod.

## Kelulusan

Hanya operator boleh meluluskan, mengaktifkan atau rollback versi (Learning Lab, dengan `APP_PASSWORD`). Sistem memberi nasihat rollback selepas 8 rugi berturut, kejatuhan 8R, atau purata negatif yang lebih teruk daripada versi asal selepas 15 trade.

## Rollback

1. Strategi: Learning Lab, butang rollback. Rekod trade kekal.
2. Penyelidikan: butang "Turn research off" pada `/intelligence`. Tiada kesan pada scanner.
3. Aplikasi: dalam Render, pilih deploy sebelumnya dan Rollback, atau revert merge commit dalam GitHub.
4. Selepas rollback aplikasi, kod lama kembali mengimbas M15 sahaja. Gred tersimpan kekal 85/70/55, tetapi kod lama membaca skor mentah, jadi tukar gred kepada 75/66/58 di Settings. Tiada rekod isyarat atau trade yang berubah.
5. Database: tiga jadual baharu (`research_experiments`, `research_units`, `agent_events`) hanya ditambah. Kod lama tidak membacanya, jadi tiada apa perlu dipadam.

## Had

- Pelayan percuma tidur apabila tiada pelawat. Penyelidikan dan shadow test hanya bergerak semasa ia berjaga.
- Eksperimen menggunakan bursa yang aktif ketika ia bermula, dan menunggu jika bursa bertukar.
- Paper record masih terlalu kecil untuk calibration (100 trade diperlukan).
