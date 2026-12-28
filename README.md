# Confluence

Scans Pionex USDT perpetuals on 1h and 4h for setups where two indicators
agree, **Ultimate SMC** and **VuManChu Cipher B**, confirmed by EMA200, MACD,
ASI(10) and ATR(14). It shows signals, follows each one on paper and backtests
the same rules. It never places orders and needs no exchange key.

## Run it

Needs Node 20+ and Docker (or your own Postgres).

```bash
docker compose up -d
```
```bash
cp .env.example .env && npm install && npm run db:push
```
```bash
npm run build && npm start
```

Open http://localhost:3000. The first scan starts by itself; later scans run
every 5 minutes while the server is up. The build downloads the Archivo font
from Google Fonts, so it needs internet access.

## Put it online

[Deploy to Render](https://render.com/deploy?repo=https://github.com/mimosacademy-ai/csip-screener)
creates the app and its database from `render.yaml`. The browser asks for a
password: use any user name, and the `APP_PASSWORD` value from the service's
Environment page. On the free plans the app sleeps after 15 minutes without
visitors, which stops scanning, and the database expires after 30 days.

On any other host, set `DATABASE_URL` and `APP_PASSWORD`. Without
`APP_PASSWORD` anyone who can reach the app can change its settings.

## The strategy

A signal is published on a closed candle only when all of these hold:

| Condition | Long (short is the mirror image) |
|---|---|
| Ultimate SMC | BUY signal within the last 3 candles |
| VuManChu Cipher B | WaveTrend cross up below zero, or bullish divergence, within 10 candles; WT1 still above WT2; no opposing divergence in the last 3 candles |
| EMA200 | price above it |
| MACD 12/26/9 | above its signal line |
| ASI(10) | above its 10-candle average |
| ATR(14) | volatility inside the allowed band |
| Higher timeframes | price above EMA200 on 1h and 4h (for 15m), 4h (for 1h), 1D (for 4h) |
| Stop distance | swept level plus 0.5 ATR, between 1 and 3 ATR away |
| Reward after costs | at least 2R at TP3 after fees, slippage and funding |
| Score | at least 75 of 100 |

Half closes at TP1 (1R). The stop of the other half moves to entry, then follows
the best price at 3 ATR. At most two signals are open in one direction; when more
qualify at once, the highest scores get the places. A setup not entered within 4 candles expires. When one candle
touches both the stop and a target, the stop counts. These are the Intraday
values; Scalper, Swing and Custom differ, and all can be changed in Settings.

Defaults that were tested on about 400 days of 1h and four years of 4h candles,
chosen on the older 65% and checked once on the rest:

| Choice | Why |
|---|---|
| 1h and 4h, not 15m | 15m had the weakest backtest |
| Trailing stop of 3 ATR after TP1 | a little better than TP2 and TP3 on 1h, no clear difference on 4h |
| Two signals per direction | smaller worst losing run in both periods |
| Crypto only | keeps one kind of market in the record; older data showed no clear difference |
| Funding and open interest are not conditions | neither helped on new data; funding is recorded with each signal |

None of this shows an edge over chance yet. The differences are small.

The score measures how complete a setup is. It is not a probability of winning.

## Where things are

| File | Holds |
|---|---|
| `src/lib/indicators/` | the two Pine scripts and the confirmations, in TypeScript |
| `src/lib/engine/confluence.ts` | the strategy, shared by scanner and backtest |
| `src/lib/engine/trade.ts` | entry, stop, targets and costs, shared by both |
| `src/lib/engine/replay.ts` | the backtest |
| `src/lib/engine/chance.ts` | the backtest's comparison with the same trades at other times |
| `src/lib/engine/v3scanner.ts` | the live scanner and signal tracking |
| `src/lib/screener.ts` | the screener's filters, sorting and CSV |
| `src/lib/providers/` | Pionex (default), Binance, Bybit, OKX |

## Tests

`npm test` runs the strategy and indicator tests offline. `npm run test:scanner`
and `npm run test:integration` use the database and live exchange data;
`test:scanner` writes real scan results to the database in `.env`.

## Keep it running

- **Always on.** For scanning around the clock use plans that do not sleep, for the app and for the database.
- **Alerts.** Set `TELEGRAM_BOT_TOKEN` and `TELEGRAM_CHAT_ID` on the server; Settings has the steps and a test button. You get signals, exits, and a warning when no scan has finished for 15 minutes.
- **Uptime monitor.** `/api/health?scan=1` answers 503 when scans have stopped and needs no password. A server that is down cannot send its own warning, so let an outside monitor check this.
- **Backup.** Settings downloads a file that a new, empty database can be restored from. With Telegram connected, a copy is sent there every day. History exports CSV.

## Limits

- Fees (0.06% per side), slippage (0.03% per side) and funding (0.01% per trade) are estimates. Set your own in Settings.
- Pionex keeps about 10,000 candles per timeframe, so 15m backtests reach back roughly 100 days.
- Pairs are picked by today's volume, which flatters older backtest periods.
- Pionex also lists tokenised stocks and commodities (GOOGLX, XAU). They are off by default and told apart by name (`src/lib/markets.ts`), so a new listing can land in the wrong group.
- Backtests treat each pair on its own; the limit on signals open at once is not applied there.
