# Spesifikasi CSIP-Screener v0.1

Aplikasi web baca-sahaja yang menyaring Pionex USDT Perpetual. Tiada pesanan dihantar dan tiada kunci API diperlukan.
Node >= 22, ES modules, tanpa dependensi atau langkah bina. Ujian: `npm test` (`node --test`).

## Pemilikan fail

| Laluan | Pemilik |
| --- | --- |
| `package.json`, `server.js`, `src/**`, `test/**` | quant-eng (T-02) |
| `public/**` | ui-builder (T-03) |
| `docs/**`, `README.md`, `CLAUDE.md` | Chief |
| `.ai-sync/**` | auditor (T-04) |

## Data Pionex

- `GET https://api.pionex.com/api/v1/market/klines?symbol=BTC_USDT_PERP&interval=15M&limit=500`
  memulangkan `{result, data:{klines:[{time,open,close,high,low,volume}]}}`: string, **terbaru dahulu**, termasuk candle yang belum tutup. `time` ialah masa buka (ms).
- `GET .../market/tickers?type=PERP` memulangkan `data.tickers[{symbol, close, amount, ...}]`; `amount` ialah volum 24 jam dalam mata wang sebut harga. Tapis akhiran `_USDT_PERP`.
- Interval: `15M`, `60M`, `4H`.
- Sejarah: 2 halaman (1000 candle) melalui `endTime`, supaya seed EMA 200 tidak mengubah bias apabila tetingkap bergerak. Sejarah dicache; imbasan seterusnya mengambil halaman terkini sahaja.
- Normalisasi: susun menaik, tukar ke nombor, tolak nilai bukan terhingga, dan buang candle dengan `time + tempoh > asOf - settleMs`. Jurang masa menghasilkan `NO_DATA`.
- `asOf` ialah `timestamp` respons Pionex yang paling awal antara tiga timeframe, bukan jam selepas muat turun selesai. `settleMs` (2 s) diperlukan kerana Pionex masih mengubah candle sejurus selepas tutup.
- **Kripto sahaja:** saham, ETF, komoditi (termasuk token bersandar emas) dan pra-IPO bertoken dikecualikan melalui `src/universe.js`. Simbol baharu berakhir `X` dikecualikan sehingga disahkan; saham baharu tanpa akhiran `X` perlu ditambah secara manual.

## Parameter (`src/config.js`, semua bernama)

EMA 200; MACD 12/26/9; ATR 14 (Wilder); WaveTrend 10/21/4, zon +-53; swing 5 kiri/5 kanan; `slAtrBuffer` 0.25; `slMinAtr` 1; `slMaxAtr` 3; `targetR` 2; `triggerLookback` 3; `minTriggers` 2; `minCandles` 260; `universeSize` 20.
Semua nilai ini ialah titik mula yang belum diuji keuntungannya.

## Isyarat (candle M15 yang sudah tutup sahaja)

1. **Bias wajib:** close H4, H1 dan M15 di sebelah EMA 200 masing-masing yang sama. Candle HTF hanya digunakan jika masa tutupnya <= masa tutup candle M15 yang dinilai.
2. **Pencetus** dalam `triggerLookback` candle terakhir, sekurang-kurangnya `minTriggers` daripada: `macd` (histogram bersilang sifar searah), `wavetrend` (WT1 bersilang WT2 searah, dengan WT1 di zon oversold bagi LONG / overbought bagi SHORT pada candle silang atau sebelumnya), `structure` (liquidity sweep swing yang sudah disahkan, atau BOS, searah). Silang `macd` dan `wavetrend` mesti masih sah pada candle yang dinilai.
3. **SL:** LONG = nilai terendah antara swing low sah terkini di bawah entry dan low `triggerLookback` candle terakhir, ditolak `slAtrBuffer` x ATR. Jika jaraknya < `slMinAtr` x ATR, lebarkan kepada `slMinAtr` x ATR. Jika > `slMaxAtr` x ATR atau tiada swing, tiada isyarat. SHORT ialah cerminan.
4. **Sasaran:** `targetR` x jarak SL, sebelum fee, slippage dan funding.

OB dan FVG yang belum dimitigasi dipaparkan sebagai konteks dan tidak mengubah keputusan.
## ASI 10 (Accumulative Swing Index, Wilder)

"10" ialah Limit Move Value `T` (`asiLimitMove` = 10), bukan tempoh. Dengan `Cp`, `Op` sebagai close dan open sebelumnya:

- `a = |H - Cp|`, `b = |L - Cp|`, `c = H - L`, `d = |Cp - Op|`, `K = max(a, b)`
- `R = a - 0.5b + 0.25d` jika `a` terbesar; `b - 0.5a + 0.25d` jika `b` terbesar; selainnya `c + 0.25d`
- `SI = 50 x ((C - Cp) + 0.5(C - O) + 0.25(Cp - Op)) / R x K / T`; `SI = 0` jika `R = 0`
- `ASI` ialah jumlah terkumpul `SI`

Nilai mutlak ASI bergantung pada candle pertama dan skala harga, jadi hanya perubahannya digunakan: `change = ASI[t] - ASI[t - asiLookback]` (`asiLookback` = 5). `direction` ialah `UP` jika `change > 0`, `DOWN` jika `< 0`, selainnya `null`.
ASI dikira pada M15 dan dipaparkan sebagai pengesahan; ia **tidak** mengubah keputusan isyarat dan tidak dikira dalam `minTriggers`.

## API tempatan

`GET /api/scan` (opsyen `?symbols=BTC,SOL`, maksimum 20, corak `^[A-Z0-9]{1,20}$`; selainnya 400). Cache pelayan 30 saat.

```json
{
  "generatedAt": "2026-12-28T20:00:00.000Z",
  "source": "pionex",
  "config": {"targetR": 2, "slMaxAtr": 3},
  "results": [{
    "symbol": "BTC_USDT_PERP",
    "status": "SIGNAL | NO_SIGNAL | NO_DATA",
    "direction": "LONG | SHORT | null",
    "reason": "Penjelasan ringkas dalam Bahasa Melayu",
    "price": 48544.4,
    "volume24h": 123456789,
    "candleCloseTime": "2026-12-28T20:00:00.000Z",
    "bias": {"h4": "UP | DOWN | null", "h1": "UP", "m15": "UP"},
    "triggers": {"macd": true, "wavetrend": false, "structure": true},
    "indicators": {"ema200": 0, "atr14": 0, "macdHist": 0, "wt1": 0, "wt2": 0},
    "asi": {"value": 0, "change": 0, "direction": "UP | DOWN | null"},
    "smc": {"event": "SWEEP | BOS | null", "orderBlock": {"low": 0, "high": 0}, "fvg": null},
    "plan": {"entry": 0, "stop": 0, "target": 0, "stopAtr": 1.4, "rr": 2}
  }]
}
```

`plan` ialah `null` kecuali `SIGNAL`. Nilai yang tiada ialah `null`, bukan 0. Kegagalan satu simbol menghasilkan `NO_DATA` bagi simbol itu; kegagalan keseluruhan menghasilkan HTTP 502 `{"error": "..."}`.

## Pelayan

`node server.js`, `PORT` lalai 3000, bind `127.0.0.1` secara lalai (`HOST` untuk menukar). Sajikan `public/` dengan perlindungan path traversal, `Content-Security-Policy: default-src 'self'`, dan `X-Content-Type-Options: nosniff`. Had serentak ke Pionex (5) dan had masa permintaan (10 s).
