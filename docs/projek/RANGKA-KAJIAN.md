# Rangka kajian

Perhati → siasat → hipotesis → trial → kajian → sahkan → banding → pemilik lulus atau tolak → pantau.

| Langkah | Bila | Kod | Ditulis di |
| --- | --- | --- | --- |
| Perhati | Setiap jam | `ops/jobs.ts` PERFORMANCE | `agent_memory` OBSERVATION |
| Siasat dan hipotesis | Setiap hari | INVESTIGATE, `lab/diagnose.ts` | HYPOTHESIS, `OPEN` |
| Trial | Setiap Ahad, GitHub Actions | `lab/cli.ts` `tryIdeas` | `lab/state.json`, kemudian RESULT |
| Kajian | 12 hari bulan, GitHub Actions | `lab/study.ts` | `lab/state.json`, kemudian RESULT dan DECISION |
| Perhatikan calon | Setiap hari pada candle baharu | `lab/registry.ts` | `signal_configs` |
| Lulus | Pemilik | Halaman Research | `signal_config_events` |

Soalan yang sama tidak diuji dua kali di bawah peraturan yang sama. Idea dibuka semula hanya jika perubahan yang dicadangkan berbeza. Champion ialah peraturan dalam kod dan tidak boleh diubah oleh ejen.

## Strategi

| ID | Keluarga dalam arahan | Status |
| --- | --- | --- |
| EMA_TREND | EMA trend following | Berjalan |
| MACD_SHIFT | MACD momentum | Berjalan |
| RANGE_FADE | Bollinger mean reversion | Makmal |
| RSI_DIVERGENCE | RSI divergence | Makmal |
| RETEST | Breakout and retest | Makmal |
| TREND, STRUCTURE_SHIFT | Market structure | Berjalan |
| SR_REACTION | Liquidity sweep reversal | Berjalan |
| FVG_RETURN | SMC entry | Makmal |
| PULLBACK | Multi-timeframe continuation | Berjalan |
| VOLATILITY | Volatility expansion | Berjalan |
| BREAKOUT, EARLY_REVERSAL, RSI_RECOVERY | Tambahan sedia ada | Berjalan |

Penapis regime ialah satu parameter kajian (`skip`), bukan strategi yang memulakan signal.

## Keputusan setakat ini

- 330 konfigurasi dalam tiga kajian: semua ditolak.
- 52 trial: tiada yang pasti melebihi sifar. Lima rugi kurang dan menunggu kajian bulanan.
- Butiran dalam [KAJIAN-STRATEGI.md](../KAJIAN-STRATEGI.md), termasuk jadual Kajian 8.
