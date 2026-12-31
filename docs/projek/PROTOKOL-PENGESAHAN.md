# Protokol pengesahan

1. **Data.** Arkib rasmi Binance USD-M, 50 pair paling aktif setiap bulan mengikut bulan sebelumnya, termasuk yang sudah dinyahsenarai. Candle tertutup sahaja.
2. **Kos.** Yuran, slippage dan funding, 0.19% pergi balik. Ujian diulang dengan kos 50% lebih tinggi.
3. **TP dan SL dalam candle yang sama.** Dikira sebagai SL.
4. **Trial (mingguan).** Hanya data sebelum tempoh terkunci. Idea mesti mendahului dalam kedua-dua separuh sejarah, dengan keyakinan yang dinaikkan mengikut bilangan idea.
5. **Kajian (bulanan).** Calon dipilih daripada data lama, diuji dengan walk-forward, kemudian satu calon sahaja dinilai pada enam bulan terakhir yang terkunci.
6. **Syarat dalam tempoh terkunci.** 100 trade, lebih baik daripada peraturan semasa, jiran tetapan bersetuju, tidak bergantung pada satu pair, bertahan dalam kebanyakan regime, melebihi sifar selepas kos dan selepas kos tambahan.
7. **Idea lewat.** Idea daripada candle terkini gagal semakan "Thought of before the sealed period", jadi keputusan paling tinggi ialah `LOSES_LESS`.
8. **Candle baharu.** Calon diperhatikan sekurang-kurangnya 28 hari dan 100 trade, dan mesti mendahului dalam 80% minggu yang disampel semula.
9. **Kelulusan.** Pemilik menekan **Approve and run**. Promosi automatik dimatikan. Rollback automatik hanya kembali kepada peraturan dalam kod.

Skor 0 hingga 100 ialah kualiti setup, bukan kebarangkalian menang. Sampel bawah 30 ditanda kecil, dan bawah 100 tidak digunakan untuk kesimpulan.
