# CSIP-Screener v2 quant and production hardening

This document is the implementation contract for `upgrade/v2-quant-hardening`.
It is a **paper-trading and research upgrade only**. No exchange order route,
live trading credential, or real-money promotion path is introduced.

## Safety boundaries

- The application reads public market data and simulates positions.
- `PAPER_ONLY` is the default readiness state. A strategy cannot become live
  from a score, an agent consensus, a signal grade, or a backtest.
- A future promotion review requires the locked forward gate: at least 60 days
  and 100 forward paper trades, plus explicit operator review. This repository
  does not implement live order placement.
- Existing paper-account, exposure, daily-loss, and cancellation safeguards
  remain in force.

## Database compatibility

Database changes are additive: new nullable columns and new tables only. Existing
rows, signal ids, paper-trade ids, strategy-version ids, and stored snapshots are
not rewritten by application startup. Backfills, when needed, are separate,
reviewable migrations with an explicit command.

The v2 additions are intentionally kept in `src/db/schema.ts` and are described
here rather than hidden in deployment scripts:

- execution/funding event records for per-trade audit;
- distributed scan lease records;
- regime and validation metadata needed for reproducible research;
- forward-gate checklist records.

A deployment must run the reviewed schema migration explicitly, for example:

```bash
npm run db:push
```

`db:push` is a development/schema synchronization command, not an automatic
container or hosting start command. Production operators should use their
reviewed migration process and verify the database before starting the app.

## Validation contract

- Offline `npm test` uses fixtures and mocked network boundaries; it makes no
  external calls.
- `npm run test:integration` is separate and requires real environment
  configuration.
- H1 and H4 are the default primary signal frames. M15 is opt-in research.
- Intrabar stop/target ambiguity is retained as dual-scenario bounds rather
  than hidden by an unknowable ordering assumption.
- Funding uses historical records where available and a labelled conservative
  estimate otherwise. Live paper quotes are stored in the approved market
  snapshot's `basis.costs.quote`; later monitor passes reuse that quote rather
  than silently substituting newer settings or a later order book. A monitor
  pass without that immutable basis leaves the signal untouched.
- AI output is context, a possible veto, or an attribution record. It is never
  a win probability and cannot approve a failed quantitative gate.

See `docs/DEPLOYMENT-V2.md` for worker/web separation and startup changes.
