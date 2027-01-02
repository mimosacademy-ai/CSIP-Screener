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

Tapisan yang paling banyak menahan setup kita ialah jarak stop: 74% candle yang ada isyarat SMC gagal di situ. Kesan melonggarkannya tidak diuji secara berasingan.

Had: data funding, buku pesanan dan bantahan agen tidak ada dalam sejarah. Pasangan dipilih daripada yang masih hidup sekarang. Data ini sudah dilihat, jadi idea seterusnya perlukan data baharu atau ujian paper.

# Kajian keempat: enjin peluang dengan skor berwajaran

Soalan: adakah sepuluh strategi masuk dengan skor berwajaran memberi lebih banyak isyarat tanpa hasil setiap dagangan yang lebih teruk daripada peraturan ketat (v6)?

**Lebih banyak: ya, kira-kira 46 kali ganda. Untung: tidak.** Purata rugi setiap dagangan lebih kecil daripada peraturan ketat dalam ketiga-tiga tempoh, tetapi bukti "tidak lebih teruk" tidak lulus syarat yang ditulis sebelum ujian. Jumlah rugi jauh lebih besar jika semua isyarat diambil, kerana bilangannya jauh lebih banyak.

Data: 50 pasangan (25 OKX, 25 Bitget), candle 15m, 1 Julai 2023 hingga 28 Disember 2026. Kos 0.19% setiap dagangan. Nilai dipilih pada CAL (1 Januari 2025 hingga 23 Mei 2026) sahaja. OLD (1 Julai 2023 hingga 31 Disember 2024) belum pernah digunakan. NEW (24 Mei hingga 28 Disember 2026) pernah dilihat oleh kajian lain, bukan oleh enjin ini. Peraturan ujian ditulis sebelum keputusan dilihat, dan OLD serta NEW dilihat sekali sahaja.

| Tempoh | Enjin | Isyarat sehari bagi 150 pasangan | Long | Dagangan | Capai TP1 | Purata selepas kos | Julat 95% | Profit factor |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| OLD | Ketat v6 | 12.0 | 51% | 1,862 | 52% | -0.105R | -0.18R hingga -0.02R | 0.81 |
| OLD | Peluang | 554.8 | 51% | 70,036 | 50% | -0.079R | -0.09R hingga -0.06R | 0.85 |
| NEW | Ketat v6 | 10.7 | 42% | 776 | 49% | -0.177R | -0.30R hingga -0.06R | 0.70 |
| NEW | Peluang | 493.3 | 47% | 29,262 | 51% | -0.079R | -0.10R hingga -0.06R | 0.85 |
| CAL | Ketat v6 | 12.4 | 29% | 2,101 | 51% | -0.118R | -0.19R hingga -0.05R | 0.79 |
| CAL | Peluang | 554.6 | 46% | 76,435 | 50% | -0.085R | -0.10R hingga -0.07R | 0.84 |

| Gred, OLD dan NEW | Isyarat sehari | Dagangan | Capai TP1 | Purata selepas kos | Julat 95% | Sebelum kos |
| --- | --- | --- | --- | --- | --- | --- |
| A | 51 | 9,572 | 52% | -0.037R | -0.08R hingga +0.01R | +0.042R |
| B | 166 | 30,768 | 51% | -0.074R | -0.09R hingga -0.05R | +0.011R |
| C | 318 | 58,958 | 50% | -0.089R | -0.10R hingga -0.08R | -0.002R |

- Tidak lebih teruk daripada v6 (perlu 90% sampel semula dalam OLD dan NEW): 77% dan 95%. **Tidak lulus.**
- Untung (perlu 97.5%): **tidak lulus** bagi semua gred.
- Gred A lebih baik daripada B dan C dalam 91% (OLD) dan 98% (NEW) sampel semula. Bezanya kecil: 0.03R dan 0.07R.
- Dengan kos 50% lebih tinggi: v6 -0.199R, peluang -0.122R, gred A -0.077R (OLD dan NEW).
- Kena stop sebelum TP1: v6 47% dan 50%, peluang 47% dan 47%.
- 19% peluang tidak pernah mencapai paras masuk. Yang masuk mengambil purata 17 minit selepas candle isyarat ditutup.
- Drawdown jika semua diambil dengan risiko sama (OLD dan NEW): v6 370R, peluang 7,860R, gred A sahaja 430R.
- Long rugi lebih banyak daripada short dalam ketiga-tiga tempoh.

Pilihan pada CAL: masuk apabila harga melepasi candle isyarat (bukan pada harga tutup), kos paling tinggi 10% daripada risiko, wajaran 20/25/20/20/15, gred 75/66/58. Tiada wajaran lain yang jelas lebih baik, jadi wajaran cadangan dikekalkan. Tiada strategi yang cukup lemah untuk dimatikan. Strategi terbaik berubah mengikut tempoh: TREND +0.002R pada CAL, -0.143R pada OLD. Jadi jangan pilih strategi berdasarkan satu tempoh.

Had: data Binance tidak dapat dicapai, jadi OKX dan Bitget digunakan. Tiada sejarah buku pesanan, funding sebenar atau bantahan panel. Pasangan dipilih daripada yang masih hidup sekarang. Semua data ini kini sudah dilihat; idea seterusnya perlukan ujian paper.

# Kajian kelima: v6 pada 1h dan 4h, gabungan indikator, parameter dan regime

**H1 tiada kelebihan. H4 positif dalam setiap bahagian yang diuji, tetapi belum melepasi syarat bukti yang ditulis lebih awal.** Strategi tidak diubah.

Data: 100 pasangan OKX, 14 Jun 2024 hingga 29 Disember 2026, kos 0.19% setiap dagangan. 60% latihan, 20% pengesahan, 20% terakhir dibuka sekali sahaja.

| Timeframe | Latihan | Pengesahan | Bahagian terakhir | Julat 95% bahagian terakhir | Masa rawak sama baik |
| --- | --- | --- | --- | --- | --- |
| H1 | -0.041R (1,535) | -0.116R (487) | +0.027R (473) | -0.12R hingga +0.20R | 23% |
| H4 | +0.357R (231) | +0.124R (109) | +0.364R (109) | -0.14R hingga +0.75R | 13% |

**Ujian tempoh lama H4** (74 pasangan, 1 Januari 2021 hingga 30 April 2024, satu hipotesis yang ditulis dahulu): 303 dagangan, +0.126R, julat -0.03R hingga +0.29R. Keyakinan 93.5% (perlu 95%), dan 3.5% masa rawak sama baik (paling banyak 5%). Satu daripada dua syarat gagal, jadi **tidak lulus**. Tempoh ini tidak digunakan dalam kajian ini, tetapi kajian awal projek yang memilih trailing stop 3 ATR menggunakan empat tahun candle 4h dan mungkin bertindih dengan sebahagiannya.

- Short menyumbang hampir semua hasil H4: +0.25R (199) dalam tempoh lama dan +0.33R (408) dalam tempoh baharu. Long -0.11R (104) dan +0.11R (49). Pemerhatian ini dibuat selepas melihat data, jadi ia hipotesis sahaja.
- 17 gabungan indikator: semua gabungan H1 rugi dalam latihan. Gabungan H4 terbaik (+0.069R latihan) menjadi -0.019R dalam pengesahan.
- 47 titik parameter pada H1: tiada yang kekal positif dengan dagangan yang mencukupi. Bahagian terakhir tidak dibuka.
- Tiada regime yang memerlukan tetapan sendiri. Skor tidak boleh dibaca sebagai peluang menang (tidak lebih baik daripada win rate keseluruhan).
- Saiz universe: H1 10 pasangan +0.18R (273), 30 +0.03R (779), 50 -0.05R (1,273), 100 -0.04R (2,508). H4 30 +0.17R (143), 50 +0.21R (224), 100 +0.31R (457). 150 tidak diukur.

Had: pasangan yang masih hidup sahaja, satu bursa, pasangan bergerak bersama, dan saiz universe ialah penerokaan.

# Kajian keenam: M15, H1 dan H4 serentak

**Tiga timeframe memberi lebih banyak isyarat, tetapi tiada satu pun terbukti untung.** Purata isyarat bergred bertambah baik daripada -0.061R kepada -0.043R sebahagiannya kerana kos H1 dan H4 lebih kecil berbanding risikonya. Kedua-dua angka itu masih rugi.

Data: 50 pasangan OKX paling aktif, candle tertutup sahaja, kos 0.19% setiap dagangan. H1 dan H4 dipilih pada 1 Februari 2025 hingga 31 Mac 2026 dan disahkan pada 1 April hingga 30 September 2026. M15 dipilih pada 1 Januari hingga 30 Jun 2026 dan disahkan pada 1 Julai hingga 30 September 2026. Tempoh terakhir, 1 Oktober hingga 28 Disember 2026, dibuka sekali selepas semua tetapan dan peraturan skor ditulis.

## Tempoh terakhir: sebelum dan selepas

"Sebelum" ialah kod `main` (M15 sahaja). "Disahkan" ialah strategi ketat, "peluang" ialah isyarat bergred di papan utama. "SL sebelum TP1" ialah isyarat palsu. "Lewat kesan" ialah jarak dari titik ekstrem harga sebelum isyarat hingga candle isyarat ditutup.

| Set | Isyarat | Sehari | LONG / SHORT | A / B / C | Trade ditutup | Menang | Purata R [90%] | RR bersih ke TP1 | PF | Drawdown | SL sebelum TP1 | Lewat kesan |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| Peluang sebelum (M15) | 15770 | 179.2 | 6695 / 9075 | 1558 / 4766 / 9446 | 12822 | 50.4% | -0.061 [-0.086, -0.035] | 2.64 | 0.88 | 832R | 47.0% | 3 candle (0.8 jam) |
| Peluang selepas: M15 | 16278 | 185.0 | 6996 / 9282 | 2081 / 6628 / 7569 | 13230 | 50.5% | -0.059 [-0.085, -0.034] | 2.64 | 0.89 | 830R | 46.9% | 3 candle (0.8 jam) |
| Peluang selepas: H1 | 5051 | 57.4 | 2139 / 2912 | 769 / 1895 / 2387 | 4032 | 51.4% | 0.002 [-0.048, 0.056] | 2.79 | 1.00 | 128R | 46.4% | 3 candle (3.0 jam) |
| Peluang selepas: H4 | 1395 | 15.9 | 671 / 724 | 236 / 551 / 608 | 997 | 51.7% | -0.016 [-0.140, 0.118] | 2.89 | 0.97 | 107R | 47.7% | 3 candle (12.0 jam) |
| Peluang selepas: semua | 22724 | 258.2 | 9806 / 12918 | 3086 / 9074 / 10564 | 18259 | 50.8% | -0.043 [-0.071, -0.015] | 2.66 | 0.92 | 856R | 46.8% | 3 candle (1.0 jam) |
| Disahkan sebelum (M15) | 324 | 3.7 | 60 / 264 | 0 / 202 / 122 | 324 | 52.8% | -0.055 [-0.229, 0.125] | - | 0.89 | 47R | 45.4% | - |
| Disahkan selepas: M15 | 324 | 3.7 | 60 / 264 | 0 / 202 / 122 | 324 | 52.8% | -0.055 [-0.229, 0.125] | - | 0.89 | 47R | 45.4% | - |
| Disahkan selepas: H1 | 120 | 1.4 | 26 / 94 | 0 / 63 / 57 | 120 | 56.7% | 0.040 [-0.276, 0.329] | - | 1.09 | 18R | 43.3% | - |
| Disahkan selepas: H4 | 39 | 0.4 | 6 / 33 | 0 / 25 / 14 | 39 | 64.1% | 0.574 [-0.282, 1.114] | - | 2.60 | 5R | 33.3% | - |
| Disahkan selepas: semua | 483 | 5.5 | 92 / 391 | 0 / 290 / 193 | 483 | 54.7% | 0.020 [-0.172, 0.217] | - | 1.04 | 63R | 43.9% | - |

Gred selepas perubahan, tempoh terakhir:

| Gred | M15 | H1 | H4 |
|---|---|---|---|
| A | -0.018R (1710) | 0.044R (618) | 0.209R (176) |
| B | -0.051R (5399) | -0.012R (1506) | -0.032R (401) |
| C | -0.078R (6121) | -0.001R (1908) | -0.095R (420) |

- Drawdown ialah jumlah R jika semua isyarat diambil dengan risiko sama. Ia bukan akaun sebenar.
- Pasaran jatuh dalam tempoh ini: short untung dan long rugi pada ketiga-tiga timeframe (H4 long -0.44R, short +0.38R). Jangan baca sebagai kelebihan short.
- H4 yang disahkan +0.57R datang daripada 39 dagangan sahaja, julat -0.28R hingga +1.11R. Ia boleh berlaku secara kebetulan.

## Tetapan yang dipilih

| Percubaan | Keputusan |
| --- | --- |
| Stop paling dekat 2 ATR | H1: lebih baik dalam 95% dan 96% sampel semula, **diguna**. H4: 96% dan 85%, tidak lulus 90%. M15: 87% dan 92%, tidak lulus. |
| Tempoh sah 2, 3, 4 atau 6 candle | Tiada beza yang jelas. Kekal 4 candle timeframe sendiri: 1 jam, 4 jam dan 16 jam. |
| Tempoh pegangan, breakout, volume, trailing, TP, buffer | Tiada yang lulus dalam kedua-dua tempoh. Nilai asal kekal. |
| Candle lebih rendah untuk masa masuk | H4 +0.040R berbanding +0.038R. Kesannya kecil; ia hanya mengubah skor. |

## Skor

Skor mentah diletak pada satu skala: 60%, 75% dan 90% calon lalu setiap timeframe (M15 57/63/72, H1 57/64/72, H4 58/65/75) menjadi 55, 70 dan 85. Jadi 85 sama jarang pada setiap timeframe.

**Skor bukan ramalan.** Sepanjang 2026 Gred A lebih baik pada setiap timeframe (M15 -0.04R, H1 +0.03R, H4 +0.07R), tetapi pada H4 susunannya terbalik dalam tempoh pengesahan (A -0.13R, C -0.01R). Tiada gred yang terbukti untung.

Timeframe lain yang searah menambah 5 mata pada M15 dan H1 sahaja. Dalam kedua-dua separuh tempoh carian, yang searah lebih baik 0.04R hingga 0.11R daripada yang berlawanan. Dalam tempoh terakhir ia kekal pada H1 (+0.07R lawan -0.08R) tetapi **tidak pada M15** (-0.05R lawan -0.04R). Mata ini dikekalkan kecil dan peraturan tidak diubah selepas tempoh terakhir dilihat.

Had: pasangan yang masih hidup sahaja, satu bursa, tiada buku pesanan, funding sebenar atau panel agen. Tempoh terakhir kini sudah dilihat; idea seterusnya perlukan data baharu atau ujian paper. Bukan nasihat kewangan.

# Kajian ketujuh: makmal yang belajar daripada keputusan

**Tiada konfigurasi baharu lulus pada mana-mana timeframe, jadi peraturan semasa kekal.** 330 konfigurasi diuji. Setiap calon terbaik kelihatan lebih baik pada data lama, tetapi tiada yang terbukti lebih baik pada enam bulan yang dikunci. Dua daripadanya menjadi lebih teruk daripada peraturan semasa. Isyarat ini belum untung dan patut dibaca sebagai maklumat, bukan arahan untuk trade.

Data: arkib rasmi Binance USD-M, 1 Januari 2023 hingga Disember 2026, 50 pasangan paling aktif setiap bulan mengikut volume bulan **sebelumnya** (396 pasangan, termasuk yang sudah dinyahsenarai). Kos 0.19% setiap trade. Julat dalam kurungan ialah 95%, dikira mengikut minggu kerana trade dalam minggu yang sama bergerak bersama. Tempoh terkunci bermula 25 Jun 2026 dan berakhir pada 27 Disember (M15), 21 Disember (H1) dan 26 November (H4), supaya setiap trade sempat tamat.

## Kenapa angka live −0.18R lebih gelap daripada sebenar

Rekod live bermula dengan −0.18R dan win rate 42.5% daripada 485 isyarat yang tamat, ketika 293 lagi masih berjalan. Trade yang rugi tamat lebih awal daripada yang untung. Kami mengulang keadaan itu pada 600 masa rawak dalam sejarah, dengan tempoh rekod yang sama seperti pelayan:

| | Purata yang sudah tamat ketika itu | Win rate | Purata isyarat yang sama selepas semuanya tamat | Win rate |
|---|---|---|---|---|
| M15 | −0.249R | 43.4% | −0.099R | 49.3% |
| H1 | −0.351R | 37.4% | −0.076R | 49.2% |
| H4 | −0.441R | 32.5% | −0.055R | 49.3% |
| Bersama | −0.302R | 40.3% | −0.084R | 49.3% |

Jadi win rate sekitar 42% pada awal rekod ialah kesan masa. Kerugian sebenar lebih kecil, tetapi ia masih kerugian. Control center kini menunjukkan kedua-dua angka.

## Punca kerugian

| | M15 | H1 | H4 |
|---|---|---|---|
| Trade dalam sejarah | 205,960 | 59,338 | 14,923 |
| Purata sebelum kos | −0.004R | −0.010R | −0.002R |
| Kos setiap trade | 0.083R | 0.054R | 0.031R |
| Purata selepas kos | −0.087R | −0.064R | −0.034R |
| Win rate | 49.6% | 49.2% | 50.0% |
| Sampai sasaran pertama | 47.5% | 47.7% | 48.7% |
| Yang rugi dan tidak pernah untung 0.3R | 49% | 49% | 51% |

1. **Arah tidak diramal.** Sasaran pertama sama jauh dengan stop, jadi syiling akan mencapainya dalam kira-kira separuh trade. Isyarat ini mencapainya sedikit kurang daripada itu. Tiada peraturan keluar boleh membaiki perkara ini sendirian.
2. **Kos menentukan hampir semua kerugian.** Sebab itulah M15 paling teruk: stopnya paling kecil berbanding kos.
3. **Stop terlalu dekat.** Di bawah 2 ATR: H4 −0.097R berbanding +0.004R, M15 −0.120R berbanding −0.080R.
4. **Masuk terlalu awal.** Masuk ketika harga masih di belakang EMA cepat: H4 −0.080R, M15 −0.098R.
5. **Strategi dalam regime yang salah.** M15 rugi dengan jelas dalam 47 pasangan strategi dan regime, H1 dalam 20, H4 dalam 3.
6. **Long lebih teruk daripada short** (M15 −0.117R lawan −0.057R, H1 −0.102R lawan −0.026R, H4 −0.073R lawan +0.008R). Ini menunjukkan arah pasaran ketika itu, jadi ia dilaporkan tetapi tidak dijadikan peraturan.
7. **Skor tidak meramal kemenangan** pada mana-mana timeframe. Ramalannya tidak lebih baik daripada win rate keseluruhan, jadi ia kekal dipanggil skor ranking.

Strategi paling lemah: SR_REACTION pada M15 (−0.101R, 48,718 trade) dan RSI_RECOVERY pada H4 (−0.158R, 328 trade). Volatiliti paling tinggi paling kurang rugi pada M15 (−0.054R) dan pasaran paling tenang paling teruk (−0.114R).

Setiap keluarga strategi yang dijalankan sendirian juga rugi:

| Keluarga | M15 | H1 | H4 |
|---|---|---|---|
| Trend following | −0.078R | −0.046R | −0.020R |
| Momentum breakout | −0.073R | −0.025R | −0.028R |
| Pullback | −0.078R | −0.043R | −0.046R |
| Mean reversion | −0.092R | −0.059R | −0.051R |
| Structure reversal | −0.086R | −0.056R | −0.028R |
| Breakout and retest | −0.077R | −0.036R | −0.022R |

## Keputusan setiap timeframe

| | M15 | H1 | H4 |
|---|---|---|---|
| Konfigurasi diuji | 109 | 113 | 108 |
| Calon terbaik | buang kebanyakan pasangan strategi dan regime | stop sekurang-kurangnya 6 ATR, buang 95 pasangan | MACD 16, breakout 60 candle, stop 4 ATR, pegang 24 candle |
| Data lama: semasa | −0.087R | −0.064R | −0.034R |
| Data lama: calon | +0.045R (1,488 trade) | +0.061R (2,708) | −0.010R (17,126) |
| **Tempoh terkunci: semasa** | −0.094R (28,447) | −0.041R (7,746) | −0.046R (1,672) |
| **Tempoh terkunci: calon** | **−0.191R** (225) | **−0.083R** (393) | **−0.021R** (1,932) |
| Calon mendahului dalam sampel semula | 13.6% | 37.0% | 85.8% (90% diperlukan) |
| Walk-forward: semasa lawan cara memilih ini | −0.086R lawan −0.017R | −0.058R lawan −0.015R | −0.024R lawan −0.023R |
| Keputusan | DITOLAK | DITOLAK | DITOLAK |

- **Kurangkan isyarat dalam keadaan buruk?** Buktinya separuh. Dalam lima latihan walk-forward M15, menapis pasangan yang lemah mengecilkan kerugian dari −0.086R ke −0.017R, dengan 6% sahaja daripada trade asal. Tetapi calon akhir yang paling ketat gagal dalam tempoh terkunci. Penapisan mengurangkan kerugian, belum menghasilkan keuntungan, dan belum cukup terbukti untuk diaktifkan.
- **Konfigurasi aktif:** `M15.0`, `H1.0` dan `H4.0`, iaitu peraturan dalam kod, kerana tiada pengganti yang terbukti.
- **Lebih baik atau lebih teruk dari masa ke masa?** 90 hari terakhir: M15 −0.073R, H1 −0.026R, H4 −0.054R. Bagi H1 dan H4, julatnya merangkumi purata sejarah dan sifar, jadi perubahan tidak dapat dibuktikan.

## Sejarah strategi dalam ranking

Trade setiap separuh tahun disusun mengikut prestasi lalu pasangan strategi, regime dan arah. Jadual menunjukkan sepertiga terbaik tolak sepertiga terburuk, pada separuh tahun berikutnya.

| | Lima separuh tahun | Digunakan dalam ranking |
|---|---|---|
| M15 | +0.038, +0.048, +0.022, +0.025, +0.044 | Ya |
| H1 | −0.083, +0.006, −0.048, +0.061, +0.016 | Tidak |
| H4 | −0.049, +0.026, −0.061, +0.018, −0.056 | Tidak |

Hanya M15 mendapat mata daripada sejarah (paling banyak 8). Pada data sebelum tempoh terkunci, sepertiga teratas ranking M15 bertambah baik daripada −0.076R kepada −0.068R. Itu lebih baik, tetapi belum untung.

## Pendedahan

- Kajian H1 dan M15 yang pertama dihentikan sebelum tempoh terkunci dibuka, untuk menambah punca "masuk terlalu awal" dan stop sehingga 6 ATR. H4 sudah dibuka sekali sebelum itu.
- Kajian M15 berhenti dengan ralat selepas 66 konfigurasi pertama, juga sebelum tempoh terkunci dibuka, dan diulang dengan benih rawak yang sama.
- Semakan "tetapan berjiran" pada H1 memakai 96 jiran. Selepas itu ia dihadkan kepada 12 supaya kajian M15 dapat siap. H1 gagal lapan daripada sembilan semakan, jadi keputusannya tidak bergantung pada perkara ini.
- Penilai diuji pada 50 pasaran rekaan yang diketahui jawapannya. Pada 25 pasaran tanpa kelebihan, tiada calon diterima. Pada 25 pasaran yang kelebihannya sudah berakhir, tiada yang disahkan untung dan 2 (8%) mendapat `LOSES_LESS`, iaitu hanya layak diperhatikan.
- Had: tiada buku pesanan, funding dianggarkan, dan panel agen tidak dikira. Kajian bulanan seterusnya akan melihat sebahagian tempoh yang sama, jadi syaratnya menjadi lebih ketat setiap kali. Bukan nasihat kewangan.

## Kajian 8: setiap strategi sendirian, dan sepuluh idea (31 Disember 2026)

Dua strategi baharu (`RSI_DIVERGENCE` dan `FVG_RETURN`) ditulis dengan peraturan tepat. Kemudian setiap satu daripada 14 strategi diuji sendirian, bersama sepuluh idea yang datang daripada punca rugi 90 hari terakhir. Data: Januari 2023 hingga 25 Jun 2026, 50 pair paling aktif setiap bulan, selepas kos 0.19%. Trade yang masih terbuka pada sempadan ditinggalkan.

**Tiada satu pun daripada 52 ujian menunjukkan purata yang pasti melebihi sifar.** Peraturan semasa: M15 −0.086R, H1 −0.062R, H4 −0.030R.

| Strategi sendirian | M15 | H1 | H4 |
| --- | --- | --- | --- |
| TREND | −0.086R (−0.105 hingga −0.067) | −0.049R (−0.086 hingga −0.011) | −0.033R (−0.109 hingga +0.043) |
| BREAKOUT | −0.069R (−0.086 hingga −0.051) | −0.024R (−0.056 hingga +0.008) | −0.026R (−0.090 hingga +0.039) |
| PULLBACK | −0.077R (−0.100 hingga −0.054) | −0.044R (−0.083 hingga −0.006) | −0.046R (−0.117 hingga +0.026) |
| EARLY_REVERSAL | −0.091R (−0.109 hingga −0.074) | −0.052R (−0.085 hingga −0.019) | −0.045R (−0.107 hingga +0.017) |
| STRUCTURE_SHIFT | −0.077R (−0.091 hingga −0.063) | −0.052R (−0.081 hingga −0.023) | −0.003R (−0.062 hingga +0.055) |
| EMA_TREND | −0.062R (−0.081 hingga −0.044) | −0.027R (−0.071 hingga +0.017) | −0.026R (−0.105 hingga +0.054) |
| MACD_SHIFT | −0.085R (−0.097 hingga −0.072) | −0.049R (−0.075 hingga −0.023) | −0.009R (−0.061 hingga +0.044) |
| RSI_RECOVERY | −0.076R (−0.110 hingga −0.042) | −0.068R (−0.136 hingga −0.000) | −0.104R (−0.221 hingga +0.012) |
| SR_REACTION | −0.092R (−0.106 hingga −0.078) | −0.054R (−0.080 hingga −0.028) | −0.033R (−0.081 hingga +0.016) |
| VOLATILITY | −0.091R (−0.112 hingga −0.071) | −0.029R (−0.067 hingga +0.009) | −0.033R (−0.107 hingga +0.042) |
| RETEST | −0.076R (−0.092 hingga −0.060) | −0.037R (−0.068 hingga −0.005) | −0.021R (−0.084 hingga +0.041) |
| RANGE_FADE | −0.094R (−0.119 hingga −0.068) | −0.028R (−0.076 hingga +0.021) | −0.012R (−0.114 hingga +0.090) |
| RSI_DIVERGENCE | −0.091R (−0.126 hingga −0.056) | −0.022R (−0.086 hingga +0.042) | −0.035R (−0.152 hingga +0.082) |
| FVG_RETURN | −0.083R (−0.106 hingga −0.059) | −0.071R (−0.121 hingga −0.021) | −0.062R (−0.150 hingga +0.027) |

Dalam kurungan ialah julat 95% bagi purata. Idea yang rugi kurang daripada peraturan semasa, dengan keyakinan yang dinaikkan mengikut bilangan ujian:

| Timeframe | Perubahan | Purata | Peraturan semasa |
| --- | --- | --- | --- |
| M15 | Kos paling banyak 6% daripada risiko | −0.062R (127,732 trade) | −0.086R |
| M15 | Hanya EMA_TREND | −0.062R (35,935) | −0.086R |
| M15 | Stop sekurang-kurangnya 3 ATR | −0.075R (183,479) | −0.086R |
| M15 | Tinggalkan pasangan strategi dan regime yang lemah | −0.079R (175,836) | −0.086R |
| H1 | Stop sekurang-kurangnya 3 ATR | −0.048R (50,937) | −0.062R |

- Semuanya masih rugi. Stop yang lebih luas mengurangkan beratnya kos, tetapi tidak menjadikan arah entry lebih tepat.
- Tiada apa ditukar. Lima idea ini masuk sebagai calon dalam kajian bulanan seterusnya.
- Larian pertama membenarkan trade sebelum sempadan ditutup oleh candle tempoh terkunci. Semakan bebas menemuinya. Semua 52 ujian diulang: tiada keputusan bertukar, dan perbezaan purata paling besar ialah 0.006R.

## Kajian 9: peraturan akaun simulasi Trader Faez (31 Disember 2026)

Soalan, bilangan calon dan syarat lulus ditulis sebelum keputusan dilihat. Data: 401,213 signal M15, H1 dan H4 dengan peraturan yang berjalan, 50 pair paling aktif setiap bulan. Reka bentuk Januari 2023 hingga Jun 2026, pengesahan Julai hingga Disember 2026. Kos 0.19%. Data 26 hingga 31 Disember tidak dipakai, kerana kerugian short pada hari itulah yang mencetuskan soalan.

**Penapis trend untuk short: keempat-empat calon gagal, jadi ia tidak dipakai.** Untuk lulus, short yang disimpan mesti jelas lebih baik daripada short yang ditolak.

| Tolak short apabila | Disimpan | Ditolak | Keyakinan (perlu 98.75%) |
| --- | --- | --- | --- |
| Regime pair BULL | −0.042R | −0.055R | 77% |
| Pair di atas EMA200 harian | −0.051R | −0.029R | 12% |
| BTC di atas EMA200 harian | −0.097R | −0.022R | 1% |
| BTC di atas EMA50 harian | −0.059R | −0.033R | 19% |

Sepanjang tempoh reka bentuk, short rugi 0.045R dan long rugi 0.112R bagi setiap trade. Kerugian short pada 26 hingga 31 Disember tidak mewakili tempoh yang panjang.

**Sasaran minimum: semua calon lulus.** Semakin jauh TP1 berbanding kos, semakin kecil kerugian. 30 kali kos dipilih mengikut peraturan (purata tolak satu ralat piawai).

| TP1 sekurang-kurangnya | Reka bentuk | Pengesahan |
| --- | --- | --- |
| tiada had | −0.078R | −0.081R |
| 12.5 x kos | −0.057R | −0.059R |
| 15 x kos | −0.051R | −0.050R |
| 20 x kos | −0.043R | −0.041R |
| 30 x kos | −0.026R | −0.041R |

**Limit order: tidak dipakai.** Limit 0.25 ATR lebih baik daripada harga tutup lulus pada semua signal (−0.064R berbanding −0.078R setiap trade). Pada signal bersasaran 30 kali kos, iaitu yang diambil akaun ini, ia tidak lebih baik: −0.026R berbanding −0.026R setiap trade, keyakinan 56%, dan 37% bagi setiap signal. Syarat gabungan ini ditulis sebelum hasilnya dilihat.

**Akaun penuh** dengan kod keputusan yang sama seperti akaun live (5 posisi, satu setiap pair, risiko 0.5%, berhenti pada −2% sehari), bermula $10,000:

| Sasaran minimum | Baki akhir | Trade | Kejatuhan terdalam |
| --- | --- | --- | --- |
| tiada | $759 | 7,266 | 92.8% |
| 15 x kos | $3,306 | 4,089 | 67.2% |
| 20 x kos | $8,086 | 3,475 | 33.8% |
| 30 x kos | $6,481 | 2,416 | 36.0% |

- Semua masih rugi. Peraturan ini mengurangkan kerugian, bukan menghasilkan untung.
- Dengan lima tempat, signal mana yang diambil sebahagiannya nasib. Dua belas pilihan rawak pada 30 x kos berakhir antara $4,765 dan $9,695, jadi beza antara 20 dan 30 dalam jadual di atas tidak bermakna.
- Had: setiap signal dianggap dilihat tepat pada masanya, funding dianggarkan, dan limit dianggap terisi apabila harga menembusinya. Kajian strategi terdahulu pernah membaca tempoh pengesahan.

## Kajian 10: H1 tanpa SR_REACTION (1 Januari 2027)

Soalan dan syarat lulus ditulis sebelum keputusan dilihat. Data: 1 Januari 2023 hingga 25 Jun 2026, 50 pair paling aktif setiap bulan (349 pair), selepas kos 0.19%. Trade yang masih terbuka pada sempadan ditinggalkan. Tempoh terkunci selepas 25 Jun 2026 tidak dibuka.

| H1 | Trade | Purata (julat 95%) | Separuh pertama | Separuh kedua |
| --- | --- | --- | --- | --- |
| Peraturan semasa | 56,828 | −0.063R (−0.080 hingga −0.047) | −0.072R | −0.054R |
| Tanpa SR_REACTION | 53,098 | −0.059R (−0.076 hingga −0.042) | −0.068R | −0.050R |

- **Lebih baik mengikut syarat, tetapi tipis:** mendahului dalam 95.7% sampel (perlu 95%) dan dalam kedua-dua separuh. Bezanya hanya 0.004R setiap trade. Syarat itu untuk satu ujian; dengan keyakinan yang dinaikkan mengikut bilangan ujian seperti Kajian 8, ia tidak lulus.
- **Tidak untung:** seluruh julat kekal di bawah sifar.
- SR_REACTION bukan strategi H1 yang paling lemah. Dalam peraturan semasa puratanya −0.055R (14,724 trade), lebih baik daripada purata keseluruhan. Rekod live −0.392R (132 isyarat, akhir Disember 2026) tidak kelihatan dalam mana-mana tahun data ini; purata tahunan terburuk ialah −0.079R (2024).
- Apabila ia ditutup, strategi lain mengisi kebanyakan tempatnya: 14,724 trade hilang, tetapi jumlah hanya turun 3,730.
- Tiada tetapan ditukar.
- Semakan kaedah: kod sebelum `960a9dd` menghasilkan semula tepat 59,480 trade pada −0.062R daripada Kajian 8, dan perbandingan yang sama di situ mendahului 98.4%. Kod semasa memberi 56,828 trade kerana commit itu menutup strategi trend ketika pasaran mendatar. `main` dan cabang pembangunan memberi angka yang sama.

## Kajian 11: semua tetapan H1 dan H4, satu demi satu (1 Januari 2027)

Soalan dan syarat ditulis sebelum keputusan dilihat. Data: 1 Januari 2023 hingga akhir Disember 2026, 50 pair paling aktif setiap bulan, selepas kos 0.19%. Carian hanya sebelum 25 Jun 2026. Setiap paksi `lab/space.ts` dicuba pada setiap nilai lain, dan setiap strategi aktif ditutup sekali: 136 ujian setiap timeframe. Lulus jika sekurang-kurangnya 100 trade, mendahului dalam 95% sampel minggu dan dalam kedua-dua separuh. Yang lulus digabungkan, paling banyak empat perubahan. Satu gabungan setiap timeframe kemudian diuji pada tempoh terkunci. Kajian 30 Disember sudah membuka tempoh itu, jadi ia bukan data yang benar-benar baharu.

| | Peraturan semasa | Untung terbukti | Lulus carian | Gabungan terbaik, carian | Gabungan, tempoh terkunci | Semasa, tempoh terkunci |
| --- | --- | --- | --- | --- | --- | --- |
| H1 | −0.063R (56,828) | 0 daripada 136 | 22 | −0.002R: EMA 15/35, stop minimum 6 ATR, masuk 1.5 ATR melepasi EMA | −0.057R (2,014) | −0.039R (7,451) |
| H4 | −0.028R (14,429) | 0 daripada 136 | 6 | −0.016R: EMA tengah 35, RSI 40, tiada ruang stop | −0.039R (1,759) | −0.050R (1,603) |

- **Kedua-duanya ditolak.** Mendahului dalam 32% (H1) dan 79% (H4) sampel, perlu 95%. Calon H1 lebih teruk daripada peraturan semasa. Tiada tetapan ditukar.
- Dengan 136 ujian pada aras 95%, beberapa lulus secara nasib dijangka. H4 hanya ada enam, jadi itu bukan bukti.
- **Stop ialah satu-satunya paksi yang konsisten.** H1, stop minimum 1 / 2 / 3 / 4 / 6 ATR: −0.071 / −0.063 / −0.049 / −0.039 / −0.028R. H4, 1 / 1.5 / 3 / 4 / 6: −0.034 / −0.028 / −0.020 / −0.015 / −0.005R. Ia kurang rugi, belum untung, dan stop sahaja tidak diuji pada tempoh terkunci.
- **Indikator hampir tidak memberi beza.** Tempoh RSI, MACD, WaveTrend dan ATR mengubah H1 paling banyak 0.002R.
- **Timeframe tinggi tidak membantu seperti disangka.** Mewajibkan persetujuan penuh: H1 −0.084R, H4 −0.043R.
- **`smc.minBodyATR` tidak memberi kesan pada isyarat bergred.** Lima nilai memberi hasil yang sama tepat; ia hanya digunakan oleh strategi strict.
- Skala skor: lantai 80 mengurangkan kerugian (H1 −0.048R, H4 −0.021R) tetapi tidak lulus 95%. Skor bukan peluang menang.
- M15 dan arah long/short tidak diuji.
- **Susulan:** stop minimum 4 ATR dipantau pada candle baharu sejak 31 Disember 2026 sebagai H1.101 dan H4.101 (`lab/trials.ts`). Ini untuk mengumpul bukti sahaja: isyarat tidak berubah, dan semakan kelulusan menolaknya walaupun hasilnya baik. Hasil 28 hari cukup sekitar awal Februari 2027 untuk H1 dan pertengahan Februari untuk H4, kerana trade perlu tamat dahulu.

## Kajian 12: isyarat lawan garis asas (2 Januari 2027)

Soalan dan syarat ini ditulis sebelum keputusan dilihat.

**Soalan:** berapa banyak hasil H1 dan H4 datang daripada isyarat, dan berapa banyak daripada bentuk stop dan sasaran sahaja?

**Data:** sama seperti Kajian 10 dan 11: 1 Januari 2023 hingga 25 Jun 2026, 50 pair paling aktif setiap bulan, peraturan semasa, kos 0.19%. Trade yang masih terbuka pada sempadan ditinggalkan. Tempoh terkunci tidak dibuka. Jumlah trade mesti sama dengan Kajian 11 (56,828 dan 14,429), jika tidak kajian ini dihentikan.

**Dua garis asas**, 100 cubaan bagi setiap isyarat, dengan arah, entry, stop, sasaran (dalam ATR), tempoh dan kos yang sama:

- **Tanpa trend:** candle selepas isyarat diganti dengan blok 12 candle daripada 500 candle sebelum isyarat pair itu, diskalakan mengikut ATR, selepas purata gerakan dibuang.
- **Masa rawak:** pelan yang sama dibuka pada candle rawak pair itu, dalam bulan ia berada dalam senarai 50 pair.

**Syarat lulus**, setiap timeframe:

1. *Ada kelebihan:* isyarat mengatasi kedua-dua garis asas dalam sekurang-kurangnya 98.75% sampel minggu (5% dibahagi empat ujian) dan dalam kedua-dua separuh tempoh.
2. *Menampung kos:* hujung bawah julat 95% purata bersih melebihi sifar.

Setiap strategi dilaporkan dengan aras 5% dibahagi bilangan strategi dan garis asas. Long/short dan regime ialah huraian sahaja. Funding sebenar dilaporkan berasingan. Kajian ini tidak menukar apa-apa tetapan, walau apa pun hasilnya.

**Keputusan (R setiap trade, selepas kos 0.19%):**

| | Isyarat | Tanpa trend | Kelebihan (julat 95%) | Masa rawak | Kelebihan (julat 95%) |
| --- | --- | --- | --- | --- | --- |
| H1 (56,828) | −0.063 | −0.062 | −0.002 (−0.018 hingga +0.015) | −0.044 | −0.019 (−0.035 hingga −0.003) |
| H4 (14,429) | −0.028 | −0.030 | +0.002 (−0.032 hingga +0.035) | −0.025 | +0.002 (−0.032 hingga +0.036) |

| | Mendahului tanpa trend | Mendahului masa rawak | Perlu | Syarat 1 | Syarat 2 |
| --- | --- | --- | --- | --- | --- |
| H1 | 42.4% | 1.1% | 98.75% | GAGAL | GAGAL |
| H4 | 53.7% | 54.1% | 98.75% | GAGAL | GAGAL |

- **Tiada kelebihan dikesan.** Hasil H1 dan H4 hampir sama dengan membuka trade yang sama bentuk tanpa isyarat. Kadar menang juga: H1 49.3% lawan 49.5%, H4 50.3% lawan 49.2% (tanpa trend).
- **Kerugian hampir semuanya kos.** Sebelum kos H1 −0.009R dan H4 +0.003R; kos mengambil 0.054R dan 0.032R. Ini menjelaskan Kajian 11: stop yang lebih jauh hanya mengecilkan kos dalam R.
- **H1 kelihatan lebih teruk daripada masa rawak.** Arah ini bukan syarat yang ditulis dahulu, jadi ia petunjuk sahaja.
- **Tiada daripada 10 strategi lulus** pada mana-mana timeframe (perlu 99.75%). Yang paling hampir: H1 SR_REACTION 88.9% dan MACD_SHIFT 87.1%, tanpa trend. Paling lemah pada H1: TREND (−0.088R dan −0.110R) dan PULLBACK (−0.023R dan −0.062R) berbanding kedua-dua garis asas.
- Long, short dan regime: tiada satu pun mengatasi kedua-dua garis asas dengan jelas.
- Funding sebenar purata 0.0014R (H1) dan 0.0032R (H4) setiap trade, jadi ia tidak mengubah kesimpulan. Seluruh posisi dikira hingga tamat, iaitu sedikit berlebihan. Ini isyarat bergred dalam makmal, bukan caj funding tekanan V3.
- **Had:** kelebihan H1 yang lebih kecil daripada kira-kira 0.02R, dan H4 kira-kira 0.03R, tidak dapat dikesan. Isyarat sebegitu masih tidak menampung kos. Data funding, order book dan kelulusan V3 tidak diuji di sini. H4 masa rawak meliputi 12,660 trade (88%); selebihnya mempunyai kurang daripada 200 candle yang layak.
- **Pembetulan selepas larian penuh pertama:** masa rawak H1 memberi angka mustahil, kerana pelan dipindahkan ke candle yang ATR-nya hampir sifar (disimpulkan: pair yang terhenti). Masa rawak kini mengikut had ATR pencari isyarat, dan kosnya dalam R disamakan dengan isyarat. Syarat lulus tidak diubah, dan hasil tanpa trend kekal sama.
- Tiada tetapan ditukar. Ulang dengan `npx tsx scripts/baseline.mts`; kod dalam `src/lib/lab/baseline.ts`, ujian `npm run test:baseline`.

## Kajian 13: funding dan aliran order sebagai penapis isyarat (2 Januari 2027)

Soalan dan syarat ini ditulis sebelum keputusan dilihat.

**Soalan:** adakah funding atau aliran order pada saat isyarat memisahkan isyarat H1 dan H4 yang baik daripada yang buruk? Kajian sumber pada 31 Disember 2026 menguji data ini sebagai strategi sendiri, bukan sebagai penapis.

**Data:** isyarat, kos dan garis asas Kajian 12, 30 cubaan setiap garis asas. Keputusan trade memakai funding sebenar menggantikan rizab 0.01%. Trade tanpa funding sebenar atau tanpa bacaan yang lengkap ditinggalkan daripada ujian itu.

**Lima bacaan**, dari candle dan bayaran yang sudah tamat sebelum isyarat sahaja, dikira mengikut arah trade (positif bermaksud trade membayar funding, atau taker membeli ke arah trade):

- FUND_1D, FUND_7D: jumlah funding 24 jam dan 7 hari.
- FLOW_1D, FLOW_7D: bahagian volume yang dibeli taker, −1 hingga 1, dalam 24 jam dan 7 hari.
- FLOW_SHIFT: FLOW_1D tolak FLOW_7D.

**Ujian:** simpan sepertiga tertinggi atau sepertiga terendah bagi setiap bacaan: 10 penapis setiap timeframe, 20 semuanya. Had sepertiga dikira daripada tempoh reka bentuk sahaja.

1. *Reka bentuk, 5 Januari 2023 hingga awal Januari 2025:* penapis diteruskan jika yang disimpan mengatasi yang ditolak dalam sekurang-kurangnya 95% sampel minggu.
2. *Pengesahan, awal Januari 2025 hingga 25 Jun 2026:* hanya penapis yang diteruskan dibuka. Ia lulus jika, pada aras 5% dibahagi bilangan yang diteruskan, yang disimpan mengatasi yang ditolak **dan** kedua-dua garis asas.
3. *Menampung kos:* hujung bawah julat 95% purata bersihnya melebihi sifar.

Lulus 2 tanpa 3 bermaksud ada maklumat, tetapi belum untung. Tempoh pengesahan pernah dilihat oleh kajian lain, termasuk kajian sumber, jadi ia bukan data yang benar-benar baharu. Open interest dan order book tidak diuji. Kajian ini tidak menukar apa-apa tetapan.

**Keputusan: tiada penapis lulus.** Lima daripada 20 diteruskan daripada tempoh reka bentuk, jadi arasnya 99%.

| Penapis (sepertiga) | Disimpan, pengesahan | Ditolak | Lawan ditolak | Lawan tanpa trend | Lawan masa rawak | Syarat 2 / 3 |
| --- | --- | --- | --- | --- | --- | --- |
| H1 FLOW_7D tertinggi | +0.036R (−0.032 hingga +0.104), 8,213 | −0.093R | 99.9% | 99.5% | 56.5% | GAGAL / GAGAL |
| H1 FLOW_1D tertinggi | +0.026R (−0.026 hingga +0.079), 8,073 | −0.087R | 100.0% | 99.6% | 67.0% | GAGAL / GAGAL |
| H1 FUND_1D terendah | −0.007R (−0.065 hingga +0.052), 6,534 | −0.064R | 94.6% | 82.6% | 43.6% | GAGAL / GAGAL |
| H1 FUND_7D terendah | −0.016R (−0.067 hingga +0.036), 5,478 | −0.058R | 91.3% | 81.8% | 39.6% | GAGAL / GAGAL |
| H4 FUND_7D terendah | +0.042R (−0.063 hingga +0.146), 1,502 | −0.030R | 88.6% | 71.2% | 66.7% | GAGAL / GAGAL |

- **Penapis flow H1 nampak baik kerana ia memilih short.** Short ialah 86% (FLOW_1D) dan 97% (FLOW_7D) daripada yang disimpan, berbanding 53% daripada semua. Short yang dibuka pada masa rawak pada pair yang sama mendapat hampir sama banyak: kelebihan hanya +0.011R dan +0.006R. Tanpa garis asas masa rawak, ini akan kelihatan seperti penemuan.
- **Petunjuk, bukan bukti:** dalam kalangan short H1 sahaja, yang disimpan lebih baik daripada yang ditolak untuk keempat-empat penapis dan dalam kedua-dua tempoh, sebanyak 0.04R hingga 0.11R. Pecahan ini dilihat selepas keputusan, jadi ia hanya boleh diuji pada candle baharu. Purata short yang disimpan dalam reka bentuk ialah −0.026R hingga +0.006R, jadi untung pun tidak ditunjukkan.
- Penapis yang diteruskan semuanya searah: bayar funding lebih rendah, dan ikut arah taker. Mengejar arah yang membayar funding tinggi paling teruk (H1 FUND_7D tertinggi −0.130R dalam reka bentuk).
- Kadar lulus palsu kaedah ini: 4 daripada 200 kajian buatan tanpa maklumat (2%).
- Tiada tetapan ditukar, dan FLOW.1 terus dipantau tanpa perubahan. Ulang dengan `npx tsx scripts/baseline.mts --filters`.
