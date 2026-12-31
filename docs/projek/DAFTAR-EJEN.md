# Daftar ejen

## Ejen runtime

Ejen ialah kod dalam pelayan yang sama. Setiap tugas disimpan dalam `agent_tasks` dengan objektif, versi strategi, cubaan, hasil dan ralat. Halaman Agents hanya menunjukkan ejen sebagai berjaya jika ada tugas atau event yang tersimpan. Tiada satu pun memerlukan Claude Code dibuka.

| # | Ejen | Tugas | Bila | Tidak boleh |
| --- | --- | --- | --- | --- |
| 01 | Chief Trading Intelligence Officer | Menghala event, menyusun soalan, ringkasan minggu | Event, setiap jam, setiap minggu | Mengatasi pengesahan |
| 02 | Market Data Intelligence | Candle, harga, bursa, lubang data | Setiap scan, 15 minit | Mencampur harga dua bursa |
| 03 | Market Regime Analyst | Regime setiap carta dan keadaan pasaran | Setiap scan, setiap jam | Menapis signal |
| 04 | Technical Analysis Specialist | Indikator, struktur, order flow | Setiap candle tertutup | Menukar peraturan |
| 05 | Quantitative Strategy Researcher | Daftar strategi, banding live dengan sejarah | Setiap hari | Menerbitkan signal |
| 06 | Signal Generation | Mencari, menilai dan mengikuti signal | Setiap candle tertutup | Mengubah signal yang sudah ditulis |
| 07 | Risk Management | Had, veto, pendedahan berkait | Setiap calon, setiap jam | Diatasi oleh ejen lain |
| 08 | Historical Performance Analyst | Hasil selepas kos, keganjilan | Setiap jam | Mencampur sejarah, paper dan live |
| 09 | Signal Failure Investigator | Punca rugi dan untung, hipotesis | Setiap hari | Menganggap hipotesis sebagai fakta |
| 10 | Strategy Evolution | Memadankan idea dengan ujian | Setiap hari, trial setiap Ahad | Mengubah peraturan aktif |
| 11 | Independent Validation | Keputusan kajian, banding challenger | Setiap hari, setiap minggu | Mencadangkan calon |
| 12 | Platform Reliability Engineer | Scan, kelewatan, memori, tugas gagal | Setiap 15 minit | Memadam rekod |

Tugas: `src/lib/ops/jobs.ts`. Giliran: `src/lib/ops/queue.ts`. Senarai dan had: `src/lib/intel/orchestrator.ts`. Jadual boleh diubah atau dimatikan dalam Settings.

Panel lapan penilai pada setup ketat (`lib/agents`) berasingan. Ia boleh menggunakan Claude jika pemilik memberi API key, dengan had USD sehari. Tanpa key, ia menggunakan peraturan tetap dan kosnya sifar.

## Ejen semasa pembangunan

| Ejen | Digunakan untuk | Hasil |
| --- | --- | --- |
| Ejen utama (Claude Code) | Audit, reka bentuk, kod, ujian, dokumen | Branch ini |
| `pemeriksa` (subagent sebenar, sekali) | Cuba membuktikan tujuh dakwaan salah, baca sahaja | Enam dakwaan bertahan. Satu gagal: trial membaca harga selepas sempadan. Empat pembetulan dan satu had masa tugas dibuat, lihat BACKLOG R1 hingga R5 |

Tiada ejen pembangunan lain dijalankan. Kerja lain dibuat oleh ejen utama kerana bahagiannya saling bergantung.
