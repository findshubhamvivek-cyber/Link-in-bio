#!/usr/bin/env bash
set -euo pipefail

# Non-destructive PostgreSQL backup & restore verification drill (measures RTO).
# Uses credentials from .env (or environment) and restores into an isolated temporary DB.

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
read_dotenv_var() {
  local key="$1"
  local file="${ROOT_DIR}/.env"
  if [[ -f "${file}" ]]; then
    grep -E "^${key}=" "${file}" | tail -n 1 | sed -E "s/^${key}=//; s/^[\"']//; s/[\"']$//"
  fi
}

POSTGRES_USER="${POSTGRES_USER:-$(read_dotenv_var POSTGRES_USER)}"
POSTGRES_DB="${POSTGRES_DB:-$(read_dotenv_var POSTGRES_DB)}"

: "${POSTGRES_USER:?POSTGRES_USER must be set}"
: "${POSTGRES_DB:?POSTGRES_DB must be set}"

DRILL_DB="${POSTGRES_DB}_restore_drill_$(date -u +%Y%m%d%H%M%S)"
DUMP_FILE="$(mktemp "/tmp/${DRILL_DB}.XXXXXX.dump")"
START_EPOCH="$(date +%s)"

cleanup() {
  rm -f "${DUMP_FILE}"
  docker compose exec -T postgres psql -U "${POSTGRES_USER}" -d postgres -v ON_ERROR_STOP=1 \
    -c "DROP DATABASE IF EXISTS \"${DRILL_DB}\" WITH (FORCE);" >/dev/null 2>&1 || true
}
trap cleanup EXIT

echo "[restore-drill] Taking logical custom-format snapshot of ${POSTGRES_DB}..."
docker compose exec -T postgres pg_dump -U "${POSTGRES_USER}" -d "${POSTGRES_DB}" -Fc > "${DUMP_FILE}"
DUMP_BYTES="$(wc -c < "${DUMP_FILE}")"
echo "[restore-drill] Dump size: ${DUMP_BYTES} bytes"

echo "[restore-drill] Creating isolated target database ${DRILL_DB}..."
docker compose exec -T postgres psql -U "${POSTGRES_USER}" -d postgres -v ON_ERROR_STOP=1 \
  -c "CREATE DATABASE \"${DRILL_DB}\";" >/dev/null

echo "[restore-drill] Restoring dump into ${DRILL_DB}..."
docker compose exec -T postgres pg_restore -U "${POSTGRES_USER}" -d "${DRILL_DB}" --no-owner --no-privileges < "${DUMP_FILE}"

echo "[restore-drill] Verifying schema integrity & monthly analytics_events partitions..."
PARTITION_COUNT="$(docker compose exec -T postgres psql -U "${POSTGRES_USER}" -d "${DRILL_DB}" -tAc \
  "SELECT count(*) FROM pg_inherits i JOIN pg_class p ON p.oid = i.inhparent WHERE p.relname = 'analytics_events';")"
TABLE_COUNT="$(docker compose exec -T postgres psql -U "${POSTGRES_USER}" -d "${DRILL_DB}" -tAc \
  "SELECT count(*) FROM information_schema.tables WHERE table_schema = 'public';")"

if [[ "${PARTITION_COUNT}" -lt 1 ]]; then
  echo "[restore-drill] ERROR: analytics_events partitions missing after restore!" >&2
  exit 1
fi

END_EPOCH="$(date +%s)"
ELAPSED="$((END_EPOCH - START_EPOCH))"
echo "[restore-drill] PASS: Restored ${TABLE_COUNT} tables (${PARTITION_COUNT} analytics_events partitions) in ${ELAPSED}s."
