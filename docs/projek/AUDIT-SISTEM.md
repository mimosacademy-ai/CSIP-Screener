# Audit sistem

Diperiksa pada 31 Disember 2026 atas `main` (864ddc3), sebelum kerja pada branch ini.

| Soalan | Jawapan | Bukti |
| --- | --- | --- |
| Apa yang sistem buat? | Mengimbas 150 pair USDT perpetual pada M15, H1 dan H4, menilai signal, dan mengikuti hasilnya atas kertas | `engine/v3scanner.ts`, `engine/ledger.ts` |
| Ada orchestration sebenar? | Separa. Event dan giliran wujud, tetapi sembilan peranan ialah label. Tiada tugas berjadual yang disimpan | `intel/orchestrator.ts` |
| Data pasaran boleh dipercayai? | Ya, dengan tukar bursa automatik. Binance menyekat IP pelayan sehingga 31 Disember 13:06 UTC, jadi Bybit digunakan | `providers/registry.ts`, `stream/` |
| Signal deterministik? | Ya. LLM pilihan, hanya memberi pendapat, dan dimatikan tanpa API key | `engine/opportunity.ts`, `agents/claude.ts` |
| Sejarah signal tepat? | Ya, tetapi ia tidak boleh dilihat satu demi satu | `signal_ledger` |
| Prestasi boleh diukur? | Ya, tetapi tiada pecahan mengikut regime, versi, pair, dan tiada julat bagi purata | `engine/signalResults.ts` |
| Kajian automatik wujud? | Ya, di GitHub Actions: diagnosis harian dan kajian bulanan. Idea daripada diagnosis tidak diuji sehingga kajian bulanan | `lab/` |
| Kerumitan tidak perlu? | Ya. Panel ejen dan sistem ditunjukkan dua kali; navigasi mempunyai 13 halaman setaraf | `intel/dashboard.ts`, `components/Nav.tsx` |

## Keputusan bagi setiap komponen

| Komponen | Keputusan | Sebab |
| --- | --- | --- |
| Provider bursa, WebSocket, had permintaan, tukar bursa | KEKAL | Teruji dengan 150 pair dan kerosakan rekaan; sumber direkod pada setiap signal |
| Indikator, regime, strategi, kos, kitar hayat trade | KEKAL | Deterministik dan bebas data masa depan |
| Panel lapan penilai dan veto risiko | KEKAL | Ada bukti kerja; veto tidak boleh diatasi |
| Makmal (diagnosis, kajian, tempoh terkunci, champion dan challenger) | KEKAL, ditambah | Sudah memisahkan pilihan daripada pengesahan |
| Bakul aliran order | KEKAL | Kajian berasingan, tidak disentuh |
| Statistik prestasi | UBAH | Digabung menjadi satu query, dengan julat, kestabilan dan 11 pecahan |
| Peranan ejen | UBAH | Sembilan label menjadi 12 ejen dengan tugas yang disimpan |
| Senarai strategi | UBAH | Peraturan kekal; ditambah daftar dengan versi, andaian, regime dan status |
| Giliran tugas dan ingatan ejen | BINA | Tidak wujud |
| Rekod penuh setiap signal | BINA | Data wujud, tiada cara untuk melihatnya |
| Panel ejen dan sistem dalam halaman Intelligence | BUANG | Pendua kepada halaman Agents dan System |
| Kod jadual lama yang tidak lagi dipaparkan | KEKAL | Rekod lama masih membacanya. Tiada rekod atau jadual dipadam |
