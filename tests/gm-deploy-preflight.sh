#!/bin/sh
# Run from repo root. No DB writes or network: invalid preflight must exit before Prisma.
set -eu
dir=$(mktemp -d /tmp/po-trader-startup.XXXXXXXX)
trap 'rm -rf "$dir"' EXIT
expect_rejected() {
  if "$@" > "$dir/denied.log" 2>&1; then
    printf '%s\n' 'Startup unexpectedly accepted invalid environment' >&2; exit 1
  else
    status=$?
    [ "$status" -eq 64 ]
  fi
  [ ! -e "$dir/qa.db" ]
}
expect_rejected env -u PO_TRADER_OWNER_PASSWORD DATABASE_URL="file:$dir/qa.db" sh scripts/start-production.sh
expect_rejected env PO_TRADER_OWNER_PASSWORD=short DATABASE_URL="file:$dir/qa.db" sh scripts/start-production.sh
expect_rejected env PO_TRADER_OWNER_PASSWORD=synthetic-local-test-password DATABASE_URL='file::memory:' sh scripts/start-production.sh
expect_rejected env PO_TRADER_OWNER_PASSWORD=synthetic-local-test-password DATABASE_URL='' sh scripts/start-production.sh
git check-ignore db/test.db.receipts.json db/test.db-wal .env.test mini-services/po-trader/tg-config.json.test.tmp
printf '%s\n' '4 fail-closed startup checks passed; no DB created; private runtime paths ignored.'
