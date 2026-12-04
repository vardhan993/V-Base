#!/usr/bin/env bash
# Nightly-safe PostgreSQL backup for V-Base.
#
# Usage:
#   DATABASE_URL='postgresql://user:pass@host/db' ./scripts/backup_postgres.sh [output-dir]
#
# Produces a compressed custom-format dump (restore with pg_restore) and prunes
# dumps older than RETENTION_DAYS. Exits non-zero on any failure so a scheduler
# (GitHub Actions, cron, Task Scheduler) can alert instead of silently logging.
#
# The dump is written in PostgreSQL's custom format, which is what
# docs/BACKUP.md and scripts/restore_postgres.sh expect.
set -euo pipefail

OUT_DIR="${1:-${BACKUP_DIR:-./backups}}"
RETENTION_DAYS="${RETENTION_DAYS:-14}"
STAMP="$(date -u +%Y%m%dT%H%M%SZ)"

: "${DATABASE_URL:?DATABASE_URL must be set (e.g. the Neon pooled DSN)}"

# asyncpg-style URLs are what the app uses; pg_dump needs a libpq URL.
PG_URL="${DATABASE_URL/postgresql+asyncpg:\/\//postgresql://}"
PG_URL="${PG_URL/postgresql+psycopg:\/\//postgresql://}"

command -v pg_dump >/dev/null 2>&1 || {
  echo "pg_dump not found. Install the PostgreSQL client (v16+) and retry." >&2
  exit 1
}

mkdir -p "$OUT_DIR"
TARGET="$OUT_DIR/vbase-${STAMP}.dump"

echo "Dumping database to $TARGET"
# --no-owner/--no-privileges keep the dump restorable into a fresh role
# (Neon, a scratch database, or a different cloud account).
pg_dump --format=custom --compress=9 --no-owner --no-privileges \
  --file="$TARGET" "$PG_URL"

# A dump that cannot be read back is not a backup.
pg_restore --list "$TARGET" >/dev/null
echo "Verified archive: $(du -h "$TARGET" | cut -f1)"

# Prune only files this script produced, so unrelated files are never deleted.
find "$OUT_DIR" -maxdepth 1 -name 'vbase-*.dump' -type f -mtime "+${RETENTION_DAYS}" -print -delete

echo "Backup complete: $TARGET"
