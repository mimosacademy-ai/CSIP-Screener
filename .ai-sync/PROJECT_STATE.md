# PROJECT_STATE: CSIP-Screener

- Kemas kini: 2026-12-29
- Fasa: 1 (aplikasi web; audit akhir T-04 selesai, keputusan PASS)
- Kod aplikasi: `server.js`, `src/`, `public/`, `test/`
- Ujian: `npm test` 40/40 lulus (Node v22.24.0)

## Memori Drive

`AI_COMMAND_CENTER` dan enam fail rujukannya tidak ditemui semasa bootstrap. Kontrak dalam repo dibina daripada arahan pengguna, bukan daripada fail tersebut.

## Task Graph (diluluskan)

| ID | Tugas | Agen | Bergantung pada | Status |
| --- | --- | --- | --- | --- |
| T-01 | Imbas repo dan tetapkan spesifikasi | scouter, Chief | - | Selesai (`docs/SPEC.md`) |
| T-02 | Enjin indikator, isyarat, SL dinamik, penapis kripto dan ujian | quant-eng | T-01 | Selesai, lulus audit |
| T-03 | Design Tokens dan UI screener | ui-builder | T-01; data sebenar daripada T-02 | Lulus audit |
| T-04 | Audit diff, keselamatan dan payload memori | auditor | T-02, T-03 | Selesai: PASS |

## Audit T-04

Disahkan dibaiki: `asOf` merentasi sempadan, margin `settleMs` 2 s, pertindihan cache (dengan ujian penjaga), SL melepasi hujung pencetus, ayat SPEC.

Penapis kripto disemak terhadap 475 PERP Pionex sebenar (327 kripto, 148 dikecualikan): tiada kripto ditemui tersalah dikecualikan.

Dibaiki oleh Chief selepas PASS, dengan ujian (tidak diaudit semula): `XAUT` dan `PAXG` dikecualikan; simbol yang dilangkau tidak lagi menyembunyikan kegagalan Pionex.

## Keputusan yang diperlukan

1. Lokasi atau kandungan fail `AI_COMMAND_CENTER`.
2. Akses push GitHub.

## Keputusan disahkan

- Platform: aplikasi web.
- ASI 10: Accumulative Swing Index (Wilder), Limit Move Value 10.
- Universe: kripto sahaja.
- SL melepasi swing sah dan hujung `triggerLookback` candle terakhir (`docs/SPEC.md`).
