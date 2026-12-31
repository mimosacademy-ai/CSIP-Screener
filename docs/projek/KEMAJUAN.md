# Kemajuan

Dikemas kini 31 Disember 2026. Fasa semasa: menunggu pemilik menyemak dan menggabungkan PR.

| Fasa | Dibina | Diuji | Dilihat berjalan |
| --- | --- | --- | --- |
| 1 Audit | Ya | – | – |
| 2 Seni bina | Ya | – | – |
| 3 Data pasaran | Sudah ada | Ya | Production |
| 4 M15, H1, H4 | Sudah ada | Ya | Production |
| 5 Rangka strategi | Ya, 14 strategi | Ya | Tempatan |
| 6 Skor dan kitar hayat | Skor sudah ada, peringkat baharu | Ya | Tempatan |
| 7 Rekod dan hasil signal | Hasil sudah ada, paparan baharu | Ya | Tempatan |
| 8 Prestasi | Ditulis semula | Ya | Tempatan |
| 9 Siasatan kegagalan | Diagnosis sudah ada, jadual dan ingatan baharu | Ya | Tempatan |
| 10 Evolusi strategi | Trial baharu | Ya | Tempatan, arkib sebenar |
| 11 Backtest dan pengesahan | Sudah ada, sempadan dan idea lewat ditambah | Ya | GitHub Actions untuk kajian |
| 12 Jadual | Ya | Ya | Tempatan |
| 13 Ingatan | Ya | Ya | Tempatan |
| 14 Dashboard | Dipermudah kepada lima bahagian utama | Ya | Tempatan |
| 15 Kos dan prestasi | Satu query, satu tugas pada satu masa, tiada LLM dalam jadual | Ya | Tempatan |
| 16 Keselamatan | Tiada laluan order; route baharu di belakang kata laluan yang sama | Ya | Tempatan |
| 17 Ujian menyeluruh | 22 senario | Ya | – |
| 18 Kriteria siap | Lihat LAPORAN-AKHIR | – | Tugas ejen belum dilihat dalam production |

## Langkah seterusnya

1. Pemilik menggabungkan PR. `main` terus deploy ke Render, dan `db:push` menambah dua jadual.
2. Selepas deploy, buka halaman Agents. 12 tugas patut selesai dalam beberapa minit selepas scan pertama.
3. Selepas Ahad pertama, semak `lab/state.json` pada branch `lab` untuk trial baharu.
4. Selepas 12 Januari, baca kajian bulanan. Kemas kini RANGKA-KAJIAN.

## Cara menyambung

`npm ci`, database yang namanya berakhir dengan `_test`, `npm run db:push`, kemudian `npm test`. Trial tempatan: `npm run lab -- trial --out <folder> --cache <folder>`. Jangan tukar peraturan yang berjalan tanpa menaikkan `STRATEGY_VERSION` dan `LAB_RULES`, dan tanpa kelulusan pemilik.
