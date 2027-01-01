# CSIP Screener

Crypto perpetuals screener and paper-trading signal system. Next.js 16, TypeScript, Drizzle, Postgres, Node 22. Its output can influence real trading decisions. It has no order route, and must not get one without explicit authorization.

The session starts with `docs/projek/CHECKPOINT.md` loaded by a hook. If it is not in context, read it first. Do not investigate again what it already records.

## Commands

- `npm run test:<area>` for one suite, `npm test` for all offline suites, `npm run test:v3` for the V3 pipeline
- `npm run typecheck`, `npm run lint`, `npm run build` (the build needs any `DATABASE_URL` value)
- `test:e2e` and `test:e2e:race` erase their database. Use only a disposable loopback database, never a hosted one.

## Where things are

`src/lib/engine` scanner, signals, lifecycle, paper accounts · `src/lib/v3` approval, risk, costs, replay · `src/lib/providers` exchanges · `src/lib/indicators` · `src/lib/lab`, `src/lib/research` studies · `src/lib/ops` scheduled jobs · `src/db/schema.ts` · `scripts/v3-worker.mts` workers

Records: `docs/v3` current architecture, policy and evidence · `docs/projek` decisions and backlog · `docs/KAJIAN-STRATEGI.md` study results. Link to them instead of repeating them.

## Routing

The main session coordinates and does most work itself. Its model is fixed until someone changes it; it cannot switch by task. Only delegation changes the model:

| Task | Do |
| --- | --- |
| Known file, one grep, a status question, a small edit, docs | Main session, no agent |
| Answer needs many files or long output condensed | `csip-explorer` (Haiku) |
| Routine feature, API, UI, query, test, known bug | Main session if it runs on Sonnet, else `csip-engineer` (Sonnet) |
| Check a finished change to signals, risk, costs, lifecycle or database | `csip-qa` (Sonnet) |
| Signal, multi-timeframe or risk design, data integrity, concurrency, security design | `csip-architect` (Opus) |

Escalate Haiku to Sonnet to Opus only for a failed verification, two failed fixes, trading, financial or security risk, or an open architecture question. Size alone is never a reason. Say why when you escalate.

The `csip-*` agents and hooks load only when a session starts inside this repository. Where they are missing, as in claude.ai project threads, use the general-purpose agent with `model` set to haiku, sonnet or opus by the same table.

An agent starts without this conversation, so a small delegated task costs more than doing it. Use one agent at a time unless the user asks for more. Give it the goal, exact paths, known facts, the acceptance check and the output you need, never whole files.

## Spend fewer tokens, not less care

- Search first, then read the lines you need. Large files: `v3scanner.ts`, `schema.ts`, `priceHub.ts`, `package-lock.json`.
- Use grep, git, tests and scripts for mechanical work.
- While iterating run the affected suite only; run everything once after the last edit. Save long output to a file and read the failures.
- Do not repeat a plan, a search or a passing run when nothing changed.
- Quote token or cost figures only from real usage data.

## Trading and data safety

1. Never invent market data, backtests, win rates or accuracy. Synthetic and fixture results are always labelled so.
2. Keep trading logic, thresholds and weights unless evidence and the user justify a change. Never lower a threshold to get more signals. A rule change also raises `STRATEGY_VERSION` and `LAB_RULES`.
3. Signals use closed candles only: no look-ahead, no repainting. Check timestamps, freshness and gaps.
4. Missing, stale or malformed critical input ends in UNKNOWN or a veto, never in zero or a favourable value.
5. Production and replay use the same approval path. Nothing, an LLM included, bypasses the risk gate.
6. H1 and H4 are the production timeframes. M15 is research only.
7. Validate entry, stop, targets, state transitions and duplicates. Keep paper-trading records.
8. Passing tests or PGlite do not prove profitability or real PostgreSQL concurrency.

## Needs the user's explicit approval

Merging or pushing to `main` (it deploys production), any deployment, any migration or write on a hosted database, changing live settings, paid infrastructure, real orders. Approval for one does not cover another. Production is Aiven; staging is a separate Supabase project. The repository is public: never commit or print credentials.

## Finish

Work is done only with evidence: command, exit code, commit. Use PASS, FAIL, BLOCKED, NOT TESTED or UNKNOWN. Update the checkpoint with the `checkpoint` skill, then report briefly in the user's language:

`TASK · MODEL USED · AGENT USED · FILES CHANGED · VALIDATION · STATUS · NEXT ACTION`
