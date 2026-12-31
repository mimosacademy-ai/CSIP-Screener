# Keputusan ujian

Data rekaan digunakan dalam ujian unit dan ujian database, dan ia bukan prestasi dagangan. Ujian yang memakai data pasaran sebenar ditanda **sebenar**.

| # | Senario | Ujian | Status |
| --- | --- | --- | --- |
| 1 | Pengambilan data sejarah | `test:lab`; trial atas arkib Binance (**sebenar**) | Lulus |
| 2 | Kemas kini data langsung | `test:feed`, `test:coverage`; pelayan tempatan dengan OKX (**sebenar**) | Lulus |
| 3 | Pemulihan candle hilang | `test:coverage`, `test:opportunity`, `test:continuous` | Lulus |
| 4 | Bursa terputus | `test:coverage`, `test:continuous`, `test:feed` | Lulus |
| 5 | Candle tertutup sahaja | `test:coverage`, `test:opportunity` | Lulus |
| 6 | Indikator | `test:indicators` | Lulus |
| 7 | Timeframe selari | `test:opportunity`, `test:lab` (tiada candle kemudian digunakan) | Lulus |
| 8 | Strategi berjalan | `test:opportunity`, `test:strategy` | Lulus |
| 9 | Signal dicipta | `test:opportunity`, `test:ledger` | Lulus |
| 10 | Ranking | `test:opportunity` | Lulus |
| 11 | Signal tamat tempoh | `test:opportunity`, `test:ops` 2 | Lulus |
| 12 | TP dan SL | `test:strategy`, `test:ledger` | Lulus |
| 13 | Kiraan prestasi | `test:ledger`, `test:ops` 5; dikira semula secara bebas | Lulus |
| 14 | Siasatan kegagalan | `test:lab`, `test:ops` 9 | Lulus |
| 15 | Hipotesis | `test:ops` 8 dan 9 | Lulus |
| 16 | Eksperimen | `test:ops` 6, `test:lab`, `test:research` | Lulus |
| 17 | Pengesahan bebas | `test:lab`, `test:ops` 6 | Lulus |
| 18 | Versi strategi | `test:lab`, `test:e2e` | Lulus |
| 19 | Orchestration ejen | `test:ops` 7 dan 9, `test:intel` | Lulus |
| 20 | Pemulihan worker | `test:ops` 7, `test:research` | Lulus |
| 21 | Ketepatan dashboard | `test:ops` 10, `test:ui`, `test:ledger` | Lulus |
| 22 | Restart | `test:ops` 9, `test:continuous`; pelayan tempatan dimulakan semula, tiada tugas berganda | Lulus |

## Larian terakhir

31 Disember 2026, atas kod branch ini. **1,742 semakan lulus, 0 gagal.** TypeScript dan ESLint bersih, build berjaya.

| Suite | Lulus | Suite | Lulus |
| --- | --- | --- | --- |
| strategy | 144 | lab | 82 |
| opportunity | 77 | flow | 18 |
| indicators | 69 | ops (baharu) | 75 |
| agents | 136 | e2e | 75 |
| data | 44 | research | 30 |
| infra | 43 | ledger | 24 |
| feed | 63 | continuous | 22 |
| coverage | 102 | openai | 3 |
| health | 9 | sources (**sebenar**) | 52 |
| intel | 93 | scanner (**sebenar**) | 147 |
| integration (**sebenar**) | 26 | ui, 14 halaman pada 3 lebar | 408 |

- Binance dan Bybit menolak lokasi mesin pembangunan, jadi `sources` melaporkan dua bursa tidak disemak. Dua sambungan itu hanya boleh disahkan dalam production.
- Selepas larian ini, satu kecacatan ditemui dengan menekan Save dalam Settings: tetapan ejen ditolak. Ia dibaiki, dua semakan ditambah dalam `test:ops`, dan butang itu diuji semula dalam browser. `ops` dan `strategy` dijalankan semula; suite lain tidak menggunakan baris yang berubah.
- Beban: 450 carta setiap scan, satu tugas ejen mengambil 2 hingga 153 ms pada mesin pembangunan. Production lebih perlahan dan belum diukur.

