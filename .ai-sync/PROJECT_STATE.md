# PROJECT_STATE: CSIP-Screener

- Kemas kini: 2026-12-29
- Fasa: 1 (T-02 hingga T-04 diluluskan, aplikasi web)
- Kod aplikasi: belum ada

## Memori Drive

`AI_COMMAND_CENTER` dan enam fail rujukannya tidak ditemui semasa bootstrap. Kontrak dalam repo dibina daripada arahan pengguna, bukan daripada fail tersebut.

## Task Graph (MENUNGGU KELULUSAN)

| ID | Tugas | Agen | Bergantung pada | Status |
| --- | --- | --- | --- | --- |
| T-01 | Imbas repo dan tetapkan spesifikasi | scouter, Chief | - | Imbasan awal; spesifikasi menunggu pengguna |
| T-02 | Enjin indikator, isyarat, SL dinamik dan ujian | quant-eng | T-01 | Belum mula |
| T-03 | Design Tokens dan UI screener | ui-builder | T-01; data sebenar daripada T-02 | Belum mula |
| T-04 | Audit diff, keselamatan dan payload memori | auditor | T-02, T-03 | Belum mula |

## Keputusan yang diperlukan

1. Lokasi atau kandungan fail `AI_COMMAND_CENTER`.

## Keputusan disahkan

- Platform: aplikasi web.
- ASI 10: Accumulative Swing Index (Wilder), Limit Move Value 10.
