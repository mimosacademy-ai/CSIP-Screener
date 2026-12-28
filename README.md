# CSIP-Screener

Penyaring isyarat baca-sahaja untuk Pionex USDT Perpetual. Tiada kunci API, tiada pesanan dihantar, tiada dependensi.

Perlu Node 22 atau lebih baharu.

```bash
npm start
```

Buka http://127.0.0.1:3000. Imbasan pertama mengambil sejarah candle, jadi ia lebih lama daripada imbasan seterusnya.

```bash
npm test
```

Peraturan isyarat dan API: [docs/SPEC.md](docs/SPEC.md). Parameter: `src/config.js`.

Isyarat bukan nasihat kewangan. Parameter belum diuji keuntungannya.
