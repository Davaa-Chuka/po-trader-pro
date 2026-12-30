#!/usr/bin/env bash
# Run from repo root. Use only installed dependencies. No shared client generation.
set -eu
modules=$(realpath "${1:-node_modules}")
qa=$(mktemp -d "${TMPDIR:-/tmp}/trader-core02.XXXXXXXX")
printf 'Isolated QA directory %s\n' "$qa"
ln -s "$modules" "$qa/node_modules"
git show 7b5c32935fd5fb33a87b884aa49599b4308d5bf2:prisma/schema.prisma > "$qa/base.prisma"
sed '/provider = "prisma-client-js"/a\  output = "./generated"' prisma/schema.prisma > "$qa/schema.prisma"
(
 cd "$qa"
 runner=(env -i PATH="$PATH" HOME="$qa" NODE_PATH="$modules" DATABASE_URL="file:$qa/local.db"
  PRISMA_GENERATE_SKIP_AUTOINSTALL=1 CHECKPOINT_DISABLE=1
  PRISMA_SCHEMA_ENGINE_BINARY="$modules/@prisma/engines/schema-engine-debian-openssl-3.0.x"
  PRISMA_QUERY_ENGINE_LIBRARY="$modules/@prisma/engines/libquery_engine-debian-openssl-3.0.x.so.node"
  "$modules/.bin/prisma")
 "${runner[@]}" migrate diff --from-empty --to-schema-datamodel ./base.prisma --script > base.sql
 "${runner[@]}" generate --schema ./schema.prisma
)
env -i PATH="$PATH" NODE_PATH="$modules" CORE02_QA="$qa" node --test --test-timeout=20000 tests/codex-core02-ledger.mjs
