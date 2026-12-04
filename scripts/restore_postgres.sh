#!/usr/bin/env bash
# Restore a V-Base dump produced by scripts/backup_postgres.sh.
#
# Usage:
#   TARGET_DATABASE_URL='postgresql://user:pass@host/scratch_db' \
#     ./scripts/restore_postgres.sh backups/vbase-20261204T020000Z.dump
#
# Safety: refuses to run without an explicit target URL and requires
# CONFIRM_RESTORE=yes, because --clean drops the objects it replaces. Practise
# this against a scratch database before you need it for real.
set -euo pipefail

DUMP="${1:?Usage: restore_postgres.sh <dump-file>}"

: "${TARGET_DATABASE_URL:?TARGET_DATABASE_URL must be set (use a scratch database)}"
[ "${CONFIRM_RESTORE:-}" = "yes" ] || {
  echo "Refusing to restore without CONFIRM_RESTORE=yes." >&2
  echo "This will drop and recreate the objects contained in the dump." >&2
  exit 1
}
[ -f "$DUMP" ] || { echo "No such dump: $DUMP" >&2; exit 1; }

PG_URL="${TARGET_DATABASE_URL/postgresql+asyncpg:\/\//postgresql://}"
PG_URL="${PG_URL/postgresql+psycopg:\/\//postgresql://}"

command -v pg_restore >/dev/null 2>&1 || {
  echo "pg_restore not found. Install the PostgreSQL client (v16+) and retry." >&2
  exit 1
}

# Prove the archive is readable before touching the target.
pg_restore --list "$DUMP" >/dev/null

echo "Restoring $DUMP"
pg_restore --clean --if-exists --no-owner --no-privileges --dbname="$PG_URL" "$DUMP"

echo "Restore finished. Run 'alembic upgrade head' and the smoke checks from docs/BACKUP.md."
