# Laporan akhir

31 Disember 2026. Status: siap dibina dan diuji, belum digabungkan ke `main`.

## 1. Ringkasan

Platform sedia ada kini mempunyai 12 ejen yang bekerja mengikut jadual, menyimpan setiap tugas dan mengingati apa yang ditemui. Kitaran kajian lengkap: signal rugi disiasat, idea ditulis, diuji pada sejarah, dan hanya calon yang lulus sampai kepada pemilik.

**Belum ada strategi yang terbukti untung selepas kos.** 52 ujian baharu pada data sebenar tidak mengubah perkara itu. Peraturan signal yang berjalan tidak diubah.

## 2. Perubahan seni bina

- **Kekal:** sambungan bursa, indikator, strategi, kos, kitar hayat trade, veto risiko, makmal, champion dan challenger, bakul aliran order.
- **Diubah:** statistik prestasi menjadi satu query dengan 11 pecahan; sembilan label peranan menjadi 12 ejen; navigasi dipendekkan kepada enam halaman utama dengan yang lain di bawah More.
- **Dibina:** giliran tugas, jadual, ingatan ejen, daftar strategi, rekod penuh signal, trial mingguan.
- **Dibuang:** panel ejen dan sistem yang berulang. Tiada rekod, jadual atau halaman dipadam.

## 3. Ejen

Semua 12 ejen mempunyai bukti kerja pada pelayan tempatan dengan data pasaran sebenar. Sepuluh mempunyai tugas berjadual; Technical Analysis dan Signal Generation bekerja dengan setiap scan. Ejen ialah kod deterministik dan tidak menggunakan LLM. Lihat [DAFTAR-EJEN.md](DAFTAR-EJEN.md).

## 4. Enjin dagangan

M15, H1 dan H4, 150 pair, 14 strategi. Sepuluh berjalan. Empat dalam makmal sahaja: breakout and retest, Bollinger mean reversion, RSI divergence dan SMC entry.

## 5. Signal

- Dihasilkan hanya daripada candle tertutup, dengan strategi, versi, regime, zon entry, SL, tiga TP dan tempoh sah.
- Skor 0 hingga 100 daripada lima bahagian: timeframe lebih tinggi, struktur, momentum, masa masuk dan risiko. Ia bukan kebarangkalian menang.
- Sembilan peringkat, daripada `DETECTED` hingga `UNRESOLVED`. TP dan SL dalam candle yang sama dikira SL.
- Setiap signal boleh dibuka dalam History dengan bacaan asalnya. Hasil yang sudah ditulis tidak berubah.

## 6. Kajian automatik

- Dalam pelayan: siasatan harian, pemadanan idea, ringkasan mingguan.
- Dalam GitHub Actions, percuma: diagnosis harian, trial setiap Ahad (baharu), kajian penuh setiap bulan.
- Ingatan memisahkan pemerhatian, hipotesis, keputusan ujian dan keputusan rasmi.

## 7. Pengesahan

1,742 semakan automatik lulus, 0 gagal, merangkumi 22 senario. Satu subagent bebas cuba menyangkal tujuh dakwaan. Ia menemui satu kebocoran data dalam trial dan empat isu lain, semuanya dibaiki dan diuji. Lihat [KEPUTUSAN-UJIAN.md](KEPUTUSAN-UJIAN.md).

## 8. Prestasi

Kajian sejarah, purata setiap trade selepas kos, Januari 2023 hingga Jun 2026:

| | Peraturan semasa | Terbaik daripada trial |
| --- | --- | --- |
| M15 | −0.086R | −0.062R |
| H1 | −0.062R | −0.048R |
| H4 | −0.030R | Tiada yang terbukti lebih baik |

Semua masih rugi. Ini hasil sejarah, bukan paper dan bukan live. Tugas ejen mengambil 2 hingga 153 ms setiap satu pada mesin pembangunan. Kos tambahan: USD 0.

## 9. Had

Lihat [HAD-DIKETAHUI.md](HAD-DIKETAHUI.md). Yang paling penting: tiada kelebihan yang terbukti, pelayan percuma tidur, dan tugas ejen belum dilihat dalam production.

## 10. Kesediaan

| Tahap | Status |
| --- | --- |
| Development-ready | Ya |
| Backtest-ready | Ya |
| Paper-trading-ready | Ya |
| Production-data-ready | Separa. Data production berjalan melalui Bybit; Binance menunggu sekatan tamat, dan ejen menunggu deploy |
| Live-trading-ready | **Tidak.** Tiada strategi terbukti untung, dan tiada laluan order dalam kod |
