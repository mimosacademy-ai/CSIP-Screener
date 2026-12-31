# v2 deployment and operations

## Paper-only deployment

The v2 application is deployed as a research/paper-trading service. It has no
live exchange order path and must not be configured with live trading keys.

## Explicit schema migration

Do not run `npm run db:push` automatically at container, web, or worker startup.
Apply the reviewed schema change explicitly, back up the database first, and
then start the application. Existing deployments keep their current schema
until that operator action.

## Worker/web separation

Set `DISABLE_SCHEDULER=1` on web-only instances. Run the scheduler in a separate
worker process when desired. The scheduler must not run in every web replica.
The distributed scan lease is the safety net when more than one worker exists;
it does not replace the worker/web separation.

## Production authentication

Set a strong `APP_PASSWORD` and, when MCP is exposed, a separate
`MCP_AUTH_TOKEN`. Mutating routes require their own operator authorization;
the global proxy is not a substitute for route-level authorization. Missing
production authentication must fail closed rather than silently exposing
changes.

## Forward gate

`FORWARD_TEST_GATE` is a locked research checklist. It records a minimum of 60
days and 100 forward paper trades before any future promotion review. It is not
permission to trade live and does not bypass operator review.
