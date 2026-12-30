# PO Trader Pro

A Next.js web signal terminal and **local synthetic-data DEMO simulator**.
The original Pocket Option and Deriv market connectors and the strategy tools
are retained, but broker order submission is locked in this candidate.

## Current verified scope

- Signal-only is the default. Scan a selected pair or the selected scanner
  list. CALL / PUT / WAIT have an expiry and original source/account identity.
- The 10-component M1 engine uses closed, consecutive OHLC bars. A displayed
  confluence score is **not** a calibrated probability of winning.
- Only an explicit local simulation opt-in can create simulated orders.
  Real-money or broker DEMO orders are not sent by the candidate.
- The SQLite receipt journal persists before submission; restart recovery,
  duplicate protection and missing-expiry UNKNOWN quarantine have local
  subprocess and browser tests. An owner may explicitly void an unresolved
  simulation record without treating it as a win or loss.
- Settings are acknowledged only after storage readback. Broker credentials
  are session-only for new connections, not written by the settings endpoint.
- Strategy Library supports JSON import and historical replay. The server
  recomputes saved results and labels the candle origin **unverified**;
  synthetic replay is not market evidence.
- Telegram is optional and requires an explicit private owner chat. External
  AI generation and adaptive thresholds are unavailable by default until
  configured and independently validated.

**Important:** Pocket Option quote parity, the market connectors' reliability
and real-world prediction accuracy have not been independently verified.
The local DEMO results use synthetic data. The original unofficial Pocket
Option connector does not establish a guaranteed or authorized feed.
Do not use this candidate with real funds or enable trade-scoped broker tokens.

## Structure

One process serves the mobile-adapted browser dashboard, Next.js API, a
Socket.IO engine at `/engine`, and `/healthz` liveness. SQLite stores
settings, signal receipts, demo trades and strategies.
The engine is under `mini-services/po-trader`, the UI under
`src/components/trader`, and the Prisma schema under `prisma/`.
Tests and evidence cover the simulator and controlled historical fixtures.

## Local production test

Use the frozen lockfile and a local SQLite database. Configure the owner
password privately in your environment before starting; at least 16
characters. Do not put the value in a Git commit, shared log or chat.

```sh
bun install --frozen-lockfile
bunx prisma generate
export DATABASE_URL=file:../db/custom.db
export NEXT_PUBLIC_ENGINE_PATH=/engine
export PO_TRADER_EXTERNAL_AI_ENABLED=0
bun run build
# Set PO_TRADER_OWNER_PASSWORD securely in your environment first.
HOST=127.0.0.1 PORT=3000 sh scripts/start-production.sh
```

Open http://127.0.0.1:3000. Sign in as the configured owner (default username
`owner`). Select **Start Simulation**, leave **SIGNAL ONLY** active, and
use **Scan now**. The engine returns WAIT if the required evidence is absent.

The legacy two-process development entry point is not a public deployment
configuration. Use the consolidated server for owner-authenticated testing.

## Hosting / deployment preflight

Only deploy after reviewing the exact tested commit and receiving the
owner's approval. Keep the existing application and database backed up.
The deployment blueprint disables automatic deployment and external AI;
it does not grant permission to activate a paid plan.

1. Set `PO_TRADER_OWNER_PASSWORD` privately in the hosting environment;
   optionally set `PO_TRADER_OWNER_USER`. Use HTTPS for access.
2. Set `DATABASE_URL` to an on-disk SQLite file in a writable directory.
   Keep the database and its `.receipts.json` journal together.
3. Use a single service instance. The startup script applies non-destructive
   Prisma schema changes only. For the exact original pre-receipt schema, it takes a private verified SQLite backup before a transactional ADD COLUMN/CREATE INDEX migration. Unknown or partially migrated schemas stop rather than applying destructive changes. The backup is adjacent to the existing database, on the same volume; protect it because it may contain legacy private account data.
4. Build the Docker image, then start it; verify owner authentication,
   `/healthz`, signal-only DEMO and storage readback.

```sh
docker build -t po-trader-pro .
# Set the owner password in your shell environment without committing it.
docker run --rm -p 127.0.0.1:3000:3000 \
  -e PO_TRADER_OWNER_PASSWORD -v po-data:/app/db po-trader-pro
```

On Render, check the service's actual plan and storage before deploying.
Free hosting can sleep, and ephemeral storage can be replaced on rebuild
or redeploy. Local same-disk restart tests **do not establish** preservation
on free hosted storage. A confirmed persistent disk or a separately
approved backup/restore workflow is required before claiming hosted
data durability. Do not purchase additional storage or hosting without
the owner's approval.

## License

[MIT](./LICENSE). The previous upstream documentation and source history
remain available in Git. Trading risk is not removed by software tests.
