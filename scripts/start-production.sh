#!/bin/sh
# Single deployed process. Never migrate or start without configured owner access.
set -eu
umask 077
owner_password="${PO_TRADER_OWNER_PASSWORD:-}"
if [ "${#owner_password}" -lt 16 ]; then
  printf '%s\n' 'Owner authentication is required (PO_TRADER_OWNER_PASSWORD: at least 16 characters).' >&2
  exit 64
fi
unset owner_password
# The image and host must provide an explicitly writable SQLite data directory.
case "${DATABASE_URL:-}" in
  file:*) ;;
  *) printf '%s\n' 'A persistent SQLite file DATABASE_URL is required.' >&2; exit 64 ;;
esac
case "${DATABASE_URL}" in
  file:|file::memory:*) printf '%s\n' 'An on-disk SQLite database is required.' >&2; exit 64 ;;
esac
export NODE_ENV=production NEXT_TELEMETRY_DISABLED=1
# Upgrade only the known pre-receipt schema using additive SQL and a private backup.
bun scripts/migrate-legacy.mjs
# Local frozen-lock dependency, no network package download, no destructive flags.
./node_modules/.bin/prisma db push --skip-generate
exec bun server.ts
