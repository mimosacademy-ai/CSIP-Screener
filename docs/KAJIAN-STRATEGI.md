# Kajian penambahbaikan isyarat M15 (langkah 2)

Tarikh: 29 Disember 2026. Tiada apa-apa dalam aplikasi atau pelayan live diubah.

## Kesimpulan

1. Tiada satu pun daripada tiga idea lulus ujian. Tiada perubahan strategi dicadangkan untuk kelulusan.
2. Strategi M15 semasa rugi pada data dua tahun: purata -0.14R setiap trade selepas kos (julat 95%: -0.20R hingga -0.07R).
3. Sebelum kos, purata hanya +0.02R, iaitu hampir sifar. Kos purata 0.16R setiap trade. Puncanya ialah isyarat masuk yang tiada kelebihan, dan kos menukarnya menjadi rugi.
4. Masuk pada masa rawak memberi purata -0.14R. Dalam 45% cubaan rawak, hasilnya sama baik atau lebih baik daripada strategi.

## Cara ujian

- Data: 25 pasangan crypto di OKX, candle M15 dengan 1h, 4h dan 1D, isyarat dari 1 Januari 2025 hingga 28 Disember 2026. Tiada candle hilang.
- Enjin: enjin backtest aplikasi. Pada BTC, trade asas kajian sama tepat dengan enjin asal.
- Nilai setiap idea dipilih pada 70% data pertama, kemudian dinilai pada 30% data terakhir (dari 24 Mei 2026).
- Kaedah dan senarai nilai ditulis sebelum keputusan dilihat. Syarat lulus ialah syarat Learning Lab dalam aplikasi.

## Keputusan pada data yang tidak digunakan untuk memilih

| Versi | Trade | Purata setiap trade | Win rate | Profit factor | Lulus |
|---|---|---|---|---|---|
| Strategi semasa | 455 | -0.201R | 45% | 0.67 | - |
| Penapis kos (kos paling tinggi 10% daripada risiko) | 129 | -0.004R | 47% | 0.99 | Tidak |
| Penapis mendatar (Choppiness 1h paling tinggi 45) | 74 | -0.137R | 46% | 0.77 | Tidak |
| Masuk selepas retest (tunggu 12 candle) | 418 | -0.209R | 46% | 0.66 | Tidak |

**Penapis kos** ialah satu-satunya idea yang jelas membantu. Ia lebih baik daripada strategi semasa dalam 97% ujian semula mingguan. Namun ia membuang kira-kira 70% trade dan hanya mengurangkan rugi kepada hampir sifar, bukan menghasilkan untung. Julatnya -0.22R hingga +0.22R. Dengan kos 50% lebih tinggi pada trade yang sama, puratanya -0.04R.

**Penapis mendatar** kelihatan baik pada data pilihan (+0.007R) tetapi jatuh pada data baharu. Ia lebih baik daripada strategi semasa dalam 63% ujian semula sahaja, di bawah syarat 90%. Label RANGING sedia ada dalam aplikasi juga tidak membantu.

**Retest** tidak membantu pada M15. Ini selari dengan kajian terdahulu pada 1h dan 4h.

## Had kajian

- Pasangan dipilih mengikut volume hari ini, jadi koin yang gagal tidak diwakili.
- Order book, bantahan panel ejen dan had dua isyarat setiap arah tidak diulang.
- Kos ialah anggaran: 0.19% setiap trade pergi balik.
- Tiga idea diuji pada data baharu yang sama. Tempoh itu tidak lagi "belum dilihat" untuk idea yang serupa.
- Semakan automatik "kos 50% lebih tinggi" menunjukkan +0.14R bagi penapis kos kerana penapis turut menjadi lebih ketat. Angka -0.04R di atas menggunakan trade yang sama dan lebih tepat.


# Kajian kedua: empat logik masuk baharu pada 1h dan 4h

Data: candle 1h OKX dari 2021 hingga 28 Disember 2026, 60 pasangan yang paling lama disenaraikan. 33 versi; satu dipilih bagi setiap logik pada 70% data pertama dan dinilai pada 30% terakhir (dari 11 Mac 2025). Kos 0.18% setiap trade dan funding 0.01% setiap 8 jam.

| Logik | Versi dipilih | Trade | Purata | Julat 95% | Lulus |
|---|---|---|---|---|---|
| Breakout ikut trend | 4h, 100 candle | 2,931 | +0.033R | -0.09R hingga +0.16R | Tidak |
| Pullback dalam trend | 4h, RSI 40 | 3,296 | +0.031R | -0.12R hingga +0.18R | Tidak |
| Momentum antara pasangan | 14 hari | 1,206 | -0.008R | -0.09R hingga +0.08R | Tidak |
| Pembalikan ke purata | 1h, 3 sisihan | 1,366 | -0.181R | -0.28R hingga -0.09R | Tidak |

Untung kecil pada logik trend 4h tidak dapat dibezakan daripada nasib. Koin yang sudah dikeluarkan daripada OKX tiada dalam data. Data ini sudah dilihat, jadi idea seterusnya perlukan data baharu atau ujian paper.

Angka yang dipaparkan dalam aplikasi datang daripada `src/lib/evidence.ts`. Kemas kini fail itu hanya dengan keputusan ujian yang lebih baharu.

# Kajian ketiga: tiga sistem contoh

Soalan: adakah idea masuk, keluar atau tapisan daripada Consensus v6.0, HighConviction v7.5 dan GridBot V5 memberi lebih banyak isyarat, isyarat yang lebih baik, atau kedua-duanya?

**Tiada satu pun untung selepas kos.** Strategi tidak diubah. Satu idea sahaja diambil, dan ia bukan peraturan masuk: melihat semula candle yang sudah tutup, supaya setup yang muncul semasa pelayan tidur tidak hilang (`src/lib/engine/recent.ts`).

Data: 50 pasangan (25 OKX daripada kajian pertama, 25 Bitget yang belum pernah digunakan), candle 15m, 1 Januari 2025 hingga 28 Disember 2026. Kos 0.19% setiap dagangan. Peraturan ujian ditulis sebelum keputusan dilihat. Pilihan dibuat pada 70% pertama; jadual ini ialah 30% terakhir, yang dilihat sekali sahaja. Julat 95% datang daripada sampel semula mingguan.

| Sistem | Isyarat sehari bagi 150 pasangan | Dagangan | Menang di TP1 | Purata selepas kos | Julat 95% |
| --- | --- | --- | --- | --- | --- |
| Sistem kita (v6) | 12 | 769 | 48% | -0.183R | -0.31R hingga -0.07R |
| Consensus v6.0 | 429 | 23,065 | 64% | -0.157R | -0.19R hingga -0.13R |
| HighConviction v7.5 | 121 | 6,316 | 73% | -0.161R | -0.20R hingga -0.13R |
| GridBot V5, A+ pada 1h | 4 | 274 | 23% | -0.439R | -0.65R hingga -0.22R |
| GridBot V5, B ke atas pada 1h | 58 | 3,909 | 34% | -0.137R | -0.24R hingga -0.04R |
| GridBot V5, B ke atas pada 15m | 108 | 8,043 | 37% | -0.122R | -0.20R hingga -0.04R |

| Satu perubahan | Isyarat sehari | Purata selepas kos | Lebih baik daripada sekarang? |
| --- | --- | --- | --- |
| Kita + trend 1h sahaja, tidak perlu 4h | 16 | -0.184R | Tidak |
| Kita + masuk selepas harga berundur 0.55 ATR | 12 | -0.273R | Tidak, lebih teruk |
| Kita + trend 1h + masuk berundur | 16 | -0.257R | Tidak, lebih teruk |
| Kita + stop dan sasaran v6.0 | 12 | -0.191R | Tidak |
| Kita + stop dan sasaran v7.5 | 12 | -0.130R | Tidak pasti |
| Kita + ADX 18 | 7 | -0.196R | Tidak |
| Kita + ADX 32 | 0.5 | -0.251R | Tidak; hanya 33 dagangan |
| Kita + tidak melawan trend kuat BTC | 11 | -0.164R | Sedikit, masih rugi |
| v6.0 + stop dan keluar kita | 350 | -0.199R | Tidak |
| v6.0 + kos paling tinggi 10% daripada risiko | 158 | -0.077R | Ya, masih rugi |
| v6.0 pada candle 1h | 114 | -0.098R | Tidak pasti |

Sebelum kos, hampir semuanya berada sekitar sifar. Kadar menang yang tinggi pada v7.5 datang daripada TP1 yang sangat dekat (0.30R): masuk pada masa rawak dengan jarak yang sama menang 75%. "Lebih baik" bermaksud lebih tinggi dalam sekurang-kurangnya 95% sampel semula. Dengan 16 perbandingan, satu atau dua boleh lulus secara kebetulan.

Tapisan yang paling banyak menahan setup kita ialah jarak stop: 72% candle yang ada isyarat SMC gagal di situ. Kesan melonggarkannya tidak diuji secara berasingan.

Had: data funding, buku pesanan dan bantahan agen tidak ada dalam sejarah. Pasangan dipilih daripada yang masih hidup sekarang. Data ini sudah dilihat, jadi idea seterusnya perlukan data baharu atau ujian paper.
