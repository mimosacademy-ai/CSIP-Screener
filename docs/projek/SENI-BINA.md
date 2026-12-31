# Seni bina

Satu pelayan Next.js, satu Postgres dan satu jadual GitHub Actions. Tiada perkhidmatan baharu dan tiada kos baharu.

| Lapisan | Tugas | Kod |
| --- | --- | --- |
| A. Data pasaran | Candle tertutup, harga langsung, lubang data, had permintaan, tukar bursa | `lib/providers`, `lib/stream` |
| B. Enjin kuantitatif | Indikator, 14 strategi, skor, hasil TP dan SL, kos, risiko | `lib/indicators`, `lib/engine` |
| C. Kajian dan ejen | Giliran, jadual, ingatan, keutamaan | `lib/ops`, `lib/intel/orchestrator.ts` |
| D. Eksperimen dan pengesahan | Trial, kajian, walk-forward, tempoh terkunci, champion dan challenger | `lib/lab`, `lib/research` |
| E. Analisis signal | Kitar hayat, rekod, prestasi, punca rugi | `engine/ledger.ts`, `signalRecords.ts`, `signalResults.ts`, `lab/diagnose.ts` |
| F. Aplikasi | Signals, Performance, Research, Agents, System | `src/app`, `src/components` |

## Aliran kajian

1. Signal tamat, dan hasilnya ditulis sekali dalam `signal_ledger`.
2. Investigator membandingkan yang rugi dengan yang untung setiap hari, dan menulis hipotesis dalam `agent_memory`.
3. Makmal menguji idea itu pada tahun-tahun sebelum tempoh terkunci setiap Ahad (`trial`).
4. Evolution memadankan keputusan dengan idea: `PROMISING` atau `REJECTED`.
5. Idea yang lebih baik masuk ke kajian bulanan. Validator merekod keputusannya.
6. Calon yang lulus hanya diperhatikan pada candle baharu. Pemilik meluluskan.

## Keputusan

| ID | Keputusan | Sebab |
| --- | --- | --- |
| K1 | Ejen ialah kod dengan satu tugas dan had tetap, bukan LLM | Pengiraan mesti tepat, boleh diulang dan percuma |
| K2 | Giliran dalam Postgres, bukan Redis atau queue luar | Tiada kos; satu pelayan sudah memadai |
| K3 | Satu tugas pada satu masa, antara scan | Pelayan mempunyai 0.15 CPU dan 512 MB |
| K4 | Tempoh yang terlepas semasa pelayan tidur tidak diganti satu demi satu | Satu semakan terbaharu sudah menjawab soalan yang sama |
| K5 | Eksperimen berat di GitHub Actions | Percuma bagi repositori awam, dan tidak bergantung pada pelayan yang tidur |
| K6 | Trial memilih hanya daripada data sebelum tempoh terkunci, dan trade yang masih terbuka pada sempadan ditinggalkan | Supaya tempoh terkunci tidak bocor |
| K7 | Idea yang lahir daripada candle terkini tidak boleh mendapat `VALIDATED` | Ia telah melihat tempoh terkunci |
| K8 | Strategi baharu bermula sebagai `LAB_ONLY` | Perubahan strategi production memerlukan pemilik |
| K9 | Database hanya ditambah: `agent_tasks` dan `agent_memory` | Boleh rollback tanpa memadam apa-apa |
