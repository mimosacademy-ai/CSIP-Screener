# Screener Cripto

Scans the most traded USDT perpetual futures on M15, H1 and H4 for long and short setups
where two indicators agree, **Ultimate SMC** and **VuManChu Cipher B**, confirmed
by EMA200, MACD, ASI(10) and ATR(14). A panel of eight agents judges each setup,
a risk manager can veto it, and every approved signal is followed on a paper
account. It never places orders and needs no exchange key.

**No edge is proven yet.** See [What the evidence says](#what-the-evidence-says).

## Run it

Needs Node 20+ and Docker (or your own Postgres).

```bash
docker compose up -d
```
```bash
cp .env.example .env && npm install && npm run db:push
```
```bash
docker compose exec -T postgres psql -U postgres -d app_db < drizzle/0001_v3_venue_pin_and_kill_switch.sql
```
```bash
npm run build && npm start
```

Open http://localhost:3000. The first scan starts by itself; later scans run
every 5 minutes while the server is up. The build downloads the Archivo font
from Google Fonts, so it needs internet access.

To run the app in Docker as well:

```bash
APP_PASSWORD=choose-one docker compose --profile app up -d --build
```

## Put it online

[Deploy to Render](https://render.com/deploy?repo=https://github.com/mimosacademy-ai/csip-screener)
provisions the app and its database from `render.yaml`, but does not initialize
its schema. Apply reviewed migrations separately before starting the service.
The browser asks for a password: use any user name, and the `APP_PASSWORD` value from the service's
Environment page. On the free plan the app sleeps after 15 minutes without
visitors and wakes when the link is opened: it scans at once, and checks the
candles that open signals missed. Render's free database expires after 30 days, so use a
lasting one: see [docs/PINDAH-DB.md](docs/PINDAH-DB.md).

`APP_DATABASE_URL`, when set, is used instead of `DATABASE_URL`. On any other host, set `DATABASE_URL` and `APP_PASSWORD`. Without
`APP_PASSWORD` anyone who can reach the app can change its settings; testing,
approving and rolling back strategy versions stay switched off until it is set.

## How a signal is made

1. **Universe.** Every 15 minutes the 150 most traded USDT perpetuals of the exchange in use are picked again from its own list; none is written in the code. Pairs with little volume, no price or another quote currency are left out, and a delisted pair is replaced at the next scan. A pair with a spread above 0.08%, a very large move or a recent listing is analysed like the others but is on hold and gives no signal.
2. **Screen.** Closed M15, H1, H4 and 1D candles are checked by fixed rules (below). Nothing goes further unless every rule holds, so most scans cost no AI call.
3. **Snapshot.** All numbers for the setup are frozen with exchange, instrument type, symbol and time. Every agent reads that same snapshot.
4. **Assessments.** Market, technical, smart money, order flow and timeframe analysts each give a side, a confidence and their evidence, without seeing each other.
5. **Debate.** Only when two of them strongly disagree. Limited rounds, all recorded.
6. **Risk manager.** Fixed limits: reward at least 1.5 after costs, 0.5% of paper equity per position, daily loss, open positions, spread, depth, fresh data. A fault of the setup is final. When only the paper account is full (positions, total risk, daily loss), the signal is published without a paper position and says so.
7. **Chief strategist.** Approved, watchlist, rejected or wait for confirmation. It cannot overrule a refused setup.
8. **Paper trade.** Approved signals are published, filled on paper, managed and closed. When one candle touches both the stop and a target, the stop counts.
9. **Review.** Every closed or cancelled signal is reviewed. One loss never changes a rule.

Without `ANTHROPIC_API_KEY` every agent works by fixed rules. With it, Claude
writes the assessments and the final decision; it can hold a setup back but not
get one past the screen or the risk manager. Its answers must cite fields of the
snapshot, and an answer with a number that is not there is thrown away and
replaced by the rules. If Claude is down or the daily budget is used up, the
rules continue.

### The rules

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
| Reward after costs | at least 1.5R at the last target |
| Score | at least 70 of 100 |

These are the Scalper values. Intraday, Swing and Custom differ, and all can be
changed in Settings. Half closes at TP1 (1R); the stop of the other half moves
to entry, then follows the best price at 3 ATR.

The score adds timeframe alignment (20), structure (20), momentum (15), volume
and order flow (15), entry (15) and risk (15). A+ starts at 90, A at 80, B at 70.
It measures how complete a setup is. It is not a probability of winning, and
neither is agreement between agents.

### Three timeframes at once

M15 runs by the Scalper preset, H1 by Intraday and H4 by Swing, all in the same scan and each with its own risk, expiry,
context and score scale (`rulesByTimeframe` in `src/lib/engine/presets.ts`). No preset has to be chosen. A Custom preset
that is switched on takes over the timeframes it names. M15 reads 1H, 4H and 1D behind it; H1 reads 4H and 1D, and M15 for
the entry; H4 reads 1D, and H1 for the entry. The chosen timeframe on the dashboard changes only what is shown.

### Signals, graded A, B and C

The board on the home page (`src/lib/engine/opportunity.ts`, `GET /api/v3/opportunities`) is a wider list that runs beside the strict signals. The
strict rules ask for a sweep of a low, momentum below zero and a price above EMA200 on three timeframes at once, which
seldom happens together. Here any one of ten strategies may start an opportunity, long or short: trend continuation,
breakout, pullback, early reversal, structure shift, EMA cross, MACD shift, RSI recovery, support or resistance
reaction, and volatility expansion. The rest of the evidence moves a score and refuses nothing.

| Part | Weight | Reads |
|---|---|---|
| Higher timeframes | 20 | side of EMA200 and structure on every timeframe behind it |
| Market structure | 25 | own structure, swings, sweep, fair value gap, EMA200 |
| Momentum | 20 | MACD, WaveTrend, RSI, ASI |
| Entry timing | 20 | distance from EMA20, candle close, volume, structure of the next lower timeframe |
| Risk and volatility | 15 | costs against the risk, stop distance, volatility |

These raw points are then put on one scale for the three timeframes: the raw score that 60%, 75% and 90% of a timeframe's
own past candidates stayed below becomes 55, 70 and 85. So 85 is equally rare on M15, H1 and H4, and no timeframe gets a bonus.

A starts at 85 and needs the higher timeframes and structure behind it, B at 70, C at 55. Five things still refuse one:
incomplete or old candles, volatility outside the band, a stop beyond 5 ATR, costs above 10% of the risk, and a score
below C. Entry is a stop order past the signal candle, valid for four candles. Each is WATCHING (forming), READY
(confirmed, price not there yet), TRIGGERED, EXPIRED, INVALIDATED or CLOSED, with its supporting, conflicting and missing
evidence. Everything is in Settings.

**Intelligent ranking** (`src/lib/engine/ranking.ts`) puts those that can still be entered first, by score, minus up to 10
points as the time to enter runs out, minus 5 if no closed candle has confirmed it, and plus or minus 5 on M15 and H1 when
the other timeframes agree or disagree on the same pair. It says how complete the evidence is, not which one will win.

Each timeframe is read again when its own candle closes (the last 24, 48 and 120 hours) and kept in memory. Between closes,
15 minute candles and the live price move every one of them on. The panel does not judge it, and
nothing on it is published, paper traded or sent.

## Data

When an exchange refuses for too many requests, nothing more is sent to it until the
pause it asked for is over. The pause is kept in the database, so a restart does not ask
again too early. Binance counts requests per IP address, and hosts such as Render share
theirs between customers, so a refusal can be someone else's doing. The cure is an address
of your own: a fixed outbound IP, or a relay named in `BINANCE_FAPI_HOSTS`. Open signals keep the price of the exchange they came from.
Pairs that follow shares, funds or currencies are left out. Coins listed less
than 30 days ago or that moved more than 30% in 24 hours give no signal (both can be changed in Settings).
The last two are safety limits, not a proven gain in results.

Binance USDT-M futures come first, then Bybit, OKX, Bitget, Gate and Pionex. There is
nothing to choose: when an exchange fails, or gives no live price for a minute, the next
one takes over and the dashboard names it. A replacement that works is kept, and Binance
returns after five minutes without a fault. Live prices arrive over WebSocket and the page
says how good they are: live, reconnecting, backup active, stale data or disconnected. Candles of two exchanges are never
mixed, and Binance Spot is never used in place of Futures. While data is stale
or has gaps, no signal is shown as valid to enter.

## How 150 pairs are followed

One WebSocket carries the 15-minute candles of every pair (`src/lib/stream/candleStream.ts`, for Binance, Bybit and OKX).
Five seconds after a candle closes the scan reads those candles, and puts the hour, four hours and day together from
them, so a normal scan sends no REST request at all. REST is for the pair list, for the history of a new pair and for
whatever the socket missed. The candle that is still forming only gives the live price and the line "if the candle
closed now"; a signal needs a closed one. Only pairs with an open signal, Bitcoin, Ether and the pair on an open page
are also followed tick by tick. A lost socket is opened again after 2, 4, 8 and at most 60 seconds, one that is silent
for 30 seconds is replaced, and when the exchange changes, everything of the old one is dropped. `CANDLE_STREAM=0`
goes back to REST alone.

The home page keeps three things apart: **confirmed signals**, **developing setups** (at least 5 of the 7 chart
conditions, with what is missing and the price to wait for) and the **watchlist**. Market coverage shows how many pairs
are wanted, subscribed, received and analysed, and under it where every chart of the last scan went: too little data,
an error, out of date, or which condition stopped it. The same numbers are at `/api/v3/coverage`.

Candles older than an analysis needs are removed every hour (M15 after 21 days, H1 after 63, H4 after 250), except
around a signal; they can be read from the exchange again. Signals, trades and reviews are never removed.

## The look

Colours, type sizes, spacing and motion are tokens at the top of `src/app/globals.css`; charts read the
same colours. `npm run test:ui` opens every page in a real browser at 375, 768 and 1280 px and checks for
console errors, sideways scroll, outside requests, menus and labels. See the top of `tests/ui.test.mts`.
Search engines and link previews see the pages only while `APP_PASSWORD` is not set. `SITE_URL` sets the
address they are given; on Render its own address is used.

## Trade page

`/trade` is for trades the visitor makes by hand on their own exchange. It shows the live
price each second and candles that move with it, sizes a plan, and checks it (stop
distance, reward after costs, risk, leverage, spread, funding, trend) with the reason for
each check beside it. It places no order and does not say when to buy or sell. Trades noted
there stay in the browser (`localStorage`) and are never sent to the server. A price
older than 15 seconds is not used for a plan or a result.

## Changing the strategy

The Learning Lab is the only way to a new version. A change needs a recurring
pattern over at least 20 closed trades, or your own proposal. It then passes
through research, proposed, backtested, paper validated and approved. The tests
compare it with the running version on later data it was not chosen on, on
several windows, with neighbouring values and with higher costs, then on paper.
Nothing becomes active until you approve it, and you can roll back at any time.
Closed trades are never edited.

Research can also look for a change by itself. It is off until you turn it on in
the Strategy lab on `/intelligence`, works between scans and stands back when the
server is busy. It can only propose. How it works, who does what and how to go back
are in [docs/SISTEM-KECERDASAN.md](docs/SISTEM-KECERDASAN.md).

## MCP tools

`POST /api/mcp` offers read-only tools to Claude and other MCP clients. In
production it stays off until `MCP_AUTH_TOKEN` is set; send it as a bearer
token. There is no tool that trades, changes settings, runs SQL or shows a
secret. The MCP tools page lists them.

## What the evidence says

The rules above lose money on M15. Replayed on OKX candles of 25 pairs from
1 January 2025 to 28 December 2026, after fees, slippage and funding, 1,536 trades
averaged -0.14R (95% range -0.20R to -0.07R). Before costs the average was +0.02R, and
trades at random times in the same direction averaged -0.14R. That is not an edge.

A cost filter, a sideways-market filter, entry after a retest and four other entry
rules on 1h and 4h were tested on later data they were not chosen on. None passed.
The method and numbers are in [docs/KAJIAN-STRATEGI.md](docs/KAJIAN-STRATEGI.md).

On 100 pairs from June 2024 to December 2026 the same rules averaged -0.04R on 1h (2,508 trades). On 4h they were
positive in every part, and made +0.13R over 303 trades from 2021 to 2024, but missed the proof set beforehand
(93.5% belief, 95% needed). No indicator combination, parameter value or market regime did better on data that did not choose it.

The graded signals do not make money either. In 2026, on 50 pairs, after costs and with the settings in use, they averaged
-0.08R on M15 (50,009 trades), -0.03R on H1 (16,514) and 0.00R on H4 (4,413). A score does not predict a win: on H4 the
order of the grades was reversed in one of three periods. See study 6 in the same document.

An earlier version of the M15 list was measured over a longer time. On 99,298 trades of 50 pairs from periods
not used to set them, after costs, they averaged -0.079R (strict rules, same periods: -0.126R). A averaged -0.037R,
B -0.074R and C -0.089R. The smaller loss comes with lower costs per trade; whether it is really better than the strict
rules did not pass the test set beforehand. Taking all of them loses far more in total, because there are far more.

So the app is a learning tool. Every signal and signal alert says it is unproven, with
the numbers from `src/lib/evidence.ts`. The home page opens in a simple view in Malay;
"Penuh" shows the full dashboard, and "Belajar" explains the terms.

A seventh study used the public Binance archive from January 2023 with delisted pairs included, and searched each timeframe
on its own. **None of 330 configurations passed.** The best on H1 made +0.061R on the past and lost 0.083R on the sealed half year; on M15 it was
+0.045R and then -0.191R, which is what the sealed half year is for. The rules therefore stay as they are.

An earlier study on about 400 days of 1h and four years of 4h candles set the
trailing stop (3 ATR after TP1), the limit of two signals per direction and
crypto only. M15 had the weakest result of the three timeframes there too.

## Where things are

| Path | Holds |
|---|---|
| `src/lib/indicators/` | the two Pine scripts and the confirmations. `adapters.ts` is the list; a new indicator is one more entry there |
| `src/lib/engine/confluence.ts`, `score.ts` | the rules and the score, shared by scanner and backtest |
| `src/lib/engine/opportunity.ts`, `opportunityFeed.ts` | the ten strategies, their score and grades, and where each opportunity stands now |
| `src/lib/engine/ranking.ts` | one order for the signals of every timeframe, the other orders, and what the timeframes say about each other |
| `src/lib/engine/lifecycle.ts`, `trade.ts`, `paper.ts` | states of a signal, exits and costs, the paper account |
| `src/lib/engine/v3scanner.ts`, `scheduler.ts` | the live scanner and its timing |
| `src/lib/engine/replay.ts`, `chance.ts` | the backtest, and its comparison with random entry times |
| `src/lib/ops/` | the twelve scheduled agents: queue, clock, jobs and memory |
| `src/lib/engine/strategies.ts` | the register of fourteen strategies |
| `docs/projek/` | audit, backlog, progress, test evidence and limits, to continue the work from |
| `src/lib/agents/` | roles, fixed rules, Claude calls, debate, risk manager, strategist |
| `src/lib/learning/` | reviews, patterns, validation, versions |
| `src/lib/intel/` | market regimes, signal quality, exposure, the nine roles and their events, the Research page's data |
| `src/lib/lab/` | the research lab: archive, diagnosis, search, walk-forward, sealed period, configurations and their rollback, the control center's data |
| `src/lib/research/` | statistics, the split of history, the search space, the judge and the research loop |
| `src/lib/providers/` | Binance, Bybit, OKX, Bitget, Gate, Pionex and the switch between them |

## Tests

`npm test` runs offline. The others need a database, and scanner and integration
also need live exchange data; `test:scanner` writes real scan results to the
database in `.env`.

| Command | Checks |
|---|---|
| `npm test` | strategy, lifecycle, indicators, agents |
| `npm run test:opportunity` | the ten strategies on both sides, no look ahead, limits, grades, states, the shared score scale, ranking, filters, and that bad data gives nothing. Part of `npm test` |
| `npm run test:data` | request limits, what each contract follows, and the plain-language decision |
| `npm run test:e2e` | a setup from panel to paper trade to review, vetoes, versions, lost data, reconnection, backup. Runs only on a database whose name ends in `_test`, and empties it |
| `npm run test:coverage` | 150 pairs: choice, socket, reconnection, exchange change, three levels, what the page shows. On recorded data, part of `npm test` |
| `npm run test:continuous` | nine scans of 150 pairs with a socket, REST and delisting fault, on a simulated clock. Same database rule as `test:e2e` |
| `npm run test:intel` | regimes without look ahead, quality, exposure, statistics, judging, roles. Part of `npm test` |
| `npm run test:research` | the research loop: restart, two processes, pause, faults, shadow test. Same database rule as `test:e2e` |
| `npm run test:trader` | the simulated account of Trader Faez: what it takes and leaves, sizes, results and limits. Same database rule as `test:e2e` |
| `npm run test:ledger` | the record of all signals and the figures of the Performance page. Same database rule as `test:e2e` |
| `npm run test:lab` | the lab on made-up markets where the answer is known: a real edge is found, noise and an edge that ended are refused; approval, shadow, rollback. Part of `npm test`; its second half needs a `_test` database |
| `npm run test:ops` | the scheduled agents: one task per period, retry, crash, memory, from losing signals to a verdict, stages, records. Part of `npm test`; its second half needs a `_test` database |
| `npm run test:scanner` | a real scan |
| `npm run test:integration` | real exchange data |

## Keep it running

- **Awake only when used.** On a free plan nothing is scanned while the page is closed, so setups in that time are missed and Telegram stays silent. After waking, the first scan of 150 pairs takes about two minutes on 0.1 CPU, and until then the page says its results are old. For scanning around the clock use plans that do not sleep, for the app and for the database. Run one scanning copy; set `DISABLE_SCHEDULER=1` on others.
- **Alerts.** Set `TELEGRAM_BOT_TOKEN` and `TELEGRAM_CHAT_ID` on the server; Settings has the steps and a test button. You get signals, exits, and a warning when no scan has finished for 15 minutes.
- **Setups of the last 24 hours.** After every newly closed candle the same rules read the last 24 hours again from closed candles, so setups that formed while the server slept are listed with their result (`src/lib/engine/recent.ts`, `GET /api/v3/recent`). They are for reference: the panel does not judge them, and they are not published, traded or sent to Telegram.
- **Performance of all signals.** After every closed candle each graded M15, H1 and H4 signal is stored with its result in `signal_ledger`, traded or not, and an ended one is never changed. The Performance page counts these and the published signals; the paper account is on the Research page (`src/lib/engine/ledger.ts`, `src/lib/engine/signalResults.ts`). After a change of exchange the open signals of the one before are followed there with its own candles, each chart once an hour. A backup holds the newest 20,000 of them, about a month.
- **Paper trades of all signals.** The Paper page is a second paper account, apart from the first. It takes every signal that entered on M15, H1 and H4, 10 USD of risk each on a start of 10,000 USD, with no limit on how many are open. It is worked out from the record above, so it needs no table and changes nothing in the first account (`src/lib/engine/allSignals.ts`, `GET /api/performance/paper`). It shows the most that was open at once and the leverage that would have taken: a real account could not hold that.
- **Trader Faez.** The first tab of the Paper page is a third simulated account, with limits: five positions at most and one for each pair, 0.5% of the balance at risk, no new trade after losing 2% in a UTC day, only signals seen within 10 minutes, and a first target at least 30 times the cost away. All of these are on the Settings page, and a change applies to the next signal. Each signal is decided once, after the scan that found it, and kept in `trader_trades` with the reason when it is left (`src/lib/engine/traderRules.ts`, `trader.ts`, `GET /api/performance/trader`). It sends no orders. On 2023 to 2026 the same rules lost about a third of the account (docs/KAJIAN-STRATEGI.md, study 9).
- **Uptime monitor.** Only for an app that should never sleep, because its visits keep the app awake. `/api/health?scan=1` answers 503 when scans have stopped and needs no password. A server that is down cannot send its own warning, so let an outside monitor check this.
- **Backup.** Settings downloads a file that a new, empty database can be restored from, with the panel, paper and learning records. With Telegram connected, a copy is sent there every day. History exports CSV.
- **The research lab.** `.github/workflows/lab.yml` diagnoses the signals every day, tries new ideas on past years every week, and studies new rules every month, on free GitHub runners. It starts once the file is on `main`; the first run can be started by hand under Actions. It writes to the branch `lab` and has no key to anything. A configuration that passes is only watched until you approve it on the Research page. GitHub switches schedules off after 60 days without activity in the repository. Details: [docs/SISTEM-KECERDASAN.md](docs/SISTEM-KECERDASAN.md). By hand: `npm run lab -- study --tf 4h`.
- **Database changes.** The checked-in Render build (`npm ci --include=dev && npm run build`) and start (`npm start`) do not apply migrations. Apply reviewed schema changes separately before starting services; `npm run db:push` is for local development, not a deploy command. Run `npm run db:check` with the address of the database first: it only reads, and names every table or column the version still needs. `/api/health` answers 503 while something is missing, so a host that waits for its health check keeps the old version running. The [V3.2 staging rebuild](deploy/v3/rebuild/README.md) is a separate, explicitly authorized operation for one empty staging database, not a production upgrade.

## Limits

- Fees (0.06% per side), slippage (0.03% per side) and funding (0.01% per trade) are estimates. Set your own in Settings.
- Paper fills assume the price reached was available. A real order can do worse.
- Pionex keeps about 10,000 candles per timeframe, so M15 backtests there reach back roughly 100 days.
- Backtests have no order book, open interest or agent panel, and treat each pair on its own; live scores include order flow, so the two are not identical.
- Pairs are picked by today's volume, which flatters older backtest periods.
- Pionex also lists tokenised stocks and commodities. They are off by default and told apart by name (`src/lib/markets.ts`), so a new listing can land in the wrong group.
