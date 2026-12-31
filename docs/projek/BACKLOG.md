# Backlog

Status: SIAP (dibina dan diuji), DISAHKAN (juga dilihat berjalan atas data sebenar), TERTANGGUH, PERLU PEMILIK.
"Utama" ialah ejen pembangunan utama, "Pemeriksa" ialah subagent semakan. Lajur Peranan ialah ejen runtime yang menerima fungsi itu.

| ID | Tugas | Peranan | Dibuat oleh | Status | Fail | Bukti | Bergantung | Baki |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| P1 | Audit sistem | Chief | Utama | SIAP | `docs/projek/AUDIT-SISTEM.md` | Kod dan production dibaca | – | – |
| P2 | Daftar 14 strategi dengan versi, andaian, regime, julat | Researcher | Utama | DISAHKAN | `engine/strategies.ts` | `test:ops` 1, halaman Research | – | – |
| P3 | Strategi RSI divergence dan SMC entry, makmal sahaja | Researcher | Utama | SIAP | `engine/opportunity.ts` | `test:opportunity`; signal strategi aktif sama tepat, 2,979 signal | P2 | Belum terbukti untung |
| P4 | Keadaan pasaran: pecutan, kehabisan, sedia breakout, sapuan liquidity | Regime | Utama | SIAP | `intel/conditions.ts` | `test:ops` 3 | – | Maklumat sahaja |
| P5 | Sembilan peringkat kitar hayat | Signals | Utama | DISAHKAN | `engine/stage.ts` | `test:ops` 2, halaman History | – | – |
| P6 | Rekod penuh setiap signal, berhalaman | Signals | Utama | DISAHKAN | `engine/signalRecords.ts`, `SignalRecordsView.tsx` | `test:ops` 11 | P5 | – |
| P7 | Prestasi: 11 pecahan, julat, kestabilan, rugi berturut | Performance | Utama | DISAHKAN | `engine/signalResults.ts`, `PerformanceView.tsx` | `test:ledger`; dikira semula oleh Pemeriksa, 165 kumpulan sama | – | – |
| P8 | Giliran tugas dengan cubaan semula dan lease | Reliability | Utama | DISAHKAN | `ops/queue.ts`, `db/schema.ts` | `test:ops` 7 | – | – |
| P9 | Jadual 15 minit, jam, hari, minggu | Chief | Utama | DISAHKAN | `ops/clock.ts`, `ops/jobs.ts` | `test:ops` 4 dan 9; 12 tugas pada data OKX sebenar | P8 | Belum dilihat dalam production |
| P10 | Ingatan ejen, empat jenis berasingan | Investigator | Utama | DISAHKAN | `ops/memory.ts` | `test:ops` 8 | P8 | – |
| P11 | Trial mingguan pada data sebelum tempoh terkunci | Evolution | Utama | DISAHKAN | `lab/cli.ts`, `lab/study.ts`, `lab.yml` | `test:ops` 6; dijalankan atas arkib sebenar | P2 | Jadual GitHub belum berjalan |
| P12 | Dashboard lima bahagian | – | Utama | DISAHKAN | `components/` | `test:ui` pada 375, 768 dan 1280 px | P6, P7, P9 | – |
| P13 | Penggunaan AI dan kos dalam System | Reliability | Utama | DISAHKAN | `queries.ts`, `SystemView.tsx` | Halaman System | – | – |
| P14 | Paper trade untuk semua signal, akaun berasingan | Performance | Utama | DISAHKAN | `engine/allSignals.ts`, `AllSignalsView.tsx` | `test:ledger`; jumlah dikira semula atas 462 dagangan sebenar, sama | P7 | – |
| P15 | Akaun simulasi Trader Faez dengan had | Performance | Utama | SIAP | `engine/trader.ts`, `engine/traderRules.ts`, `TraderView.tsx` | `test:trader`; kajian 9 | P14 | Belum dilihat dalam production |
| R7 | Signal terbuka tidak diikut lagi selepas bursa bertukar | Signals | Utama | DISAHKAN | `engine/ledger.ts` | Ujian baharu; 60 signal OKX sebenar diikut semula, semua sama | – | Belum dilihat dalam production |
| R1 | Trial membaca harga selepas sempadan | Validator | Pemeriksa jumpa, Utama baiki | SIAP | `lab/cli.ts` | Ujian baharu; semua trial diulang | P11 | – |
| R2 | Idea boleh berubah tanpa ujian baharu | Investigator | Pemeriksa jumpa, Utama baiki | SIAP | `ops/memory.ts` | Ujian baharu | P10 | – |
| R3 | Penanda halaman rosak memberi ralat 500 | Signals | Pemeriksa jumpa, Utama baiki | SIAP | `engine/signalRecords.ts` | Ujian baharu | P6 | – |
| R4 | Ralat database boleh dilihat pada halaman | Reliability | Pemeriksa jumpa, Utama baiki | SIAP | `ops/queue.ts` | Ujian baharu | P8 | – |
| R5 | Tugas yang tergantung menghentikan yang lain | Reliability | Pemeriksa jumpa, Utama baiki | SIAP | `ops/queue.ts` | Ujian baharu, had empat minit | P8 | – |
| R6 | Tetapan jadual ejen ditolak semasa disimpan | Reliability | Utama | SIAP | `settings-validator.ts` | Ujian baharu, dan butang Save dalam browser | P9 | – |
| N1 | Gabungkan PR dan lihat tugas pertama dalam production | Reliability | Pemilik | PERLU PEMILIK | – | – | P9 | `main` terus deploy ke Render |
| N2 | Semak Binance selepas sekatan tamat | Data | Utama | TERTANGGUH | – | – | – | 31 Disember, 21:20 MYT |
| N3 | Baca trial Ahad pertama dan kajian 12 Januari | Validator | Utama | TERTANGGUH | – | – | N1 | – |
