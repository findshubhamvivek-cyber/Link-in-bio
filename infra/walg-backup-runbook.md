# PostgreSQL WAL-G Backup & Disaster Recovery Runbook

## 1. Recovery Objectives (Plan v3 §6.4)
- **RPO (Recovery Point Objective):** ~5 minutes via continuous WAL archiving (`archive_timeout = 300s`).
- **RTO (Recovery Time Objective):** < 1 hour on a fresh Hetzner CX33 (4 vCPU, 8 GB RAM, 80 GB NVMe).
- **Backup target:** Dedicated private Cloudflare R2 bucket (`s3://<backup-bucket>/pg-walg`) with versioning and lifecycle retention (30 days base backups + WAL segments).
- **Secondary safety net:** Daily encrypted `pg_dump` custom-format archive (`-Fc`) uploaded to R2 for portable logical restores.

---

## 2. Production PostgreSQL 16 WAL-G Configuration
Configure these PostgreSQL parameters in `postgresql.conf` (or Docker command flags):

```ini
wal_level = replica
archive_mode = on
archive_timeout = 300
archive_command = 'wal-g wal-push %p'
max_wal_senders = 4
```

Required WAL-G environment variables on the Postgres/backup sidecar (stored in Coolify/Host secrets — never committed):

```bash
WALG_S3_PREFIX=s3://<backup-bucket>/pg-walg
AWS_ENDPOINT=https://<account_id>.r2.cloudflarestorage.com
AWS_REGION=auto
AWS_ACCESS_KEY_ID=<r2-backup-key>
AWS_SECRET_ACCESS_KEY=<r2-backup-secret>
AWS_S3_FORCE_PATH_STYLE=true
WALG_LIBSODIUM_KEY_PATH=/etc/walg/backup.key
WALG_COMPRESSION_METHOD=zstd
```

Scheduled cron jobs on the Hetzner host:
- **02:00 UTC daily:** `wal-g backup-push /var/lib/postgresql/data`
- **02:30 UTC daily:** `wal-g delete retain FULL 14 --confirm`
- **03:00 UTC daily:** Logical `pg_dump -Fc` snapshot to R2 (`daily-dumps/YYYY-MM-DD.dump`).

---

## 3. Point-in-Time Recovery (PITR) Procedure
1. Provision a fresh Hetzner CX33 host and install Docker + WAL-G.
2. Stop the `web` and `worker` containers so no writes race with recovery.
3. Empty the target PostgreSQL data directory and pull the latest base backup:
   ```bash
   wal-g backup-fetch /var/lib/postgresql/data LATEST
   touch /var/lib/postgresql/data/recovery.signal
   ```
4. Append recovery directives to `postgresql.auto.conf`:
   ```ini
   restore_command = 'wal-g wal-fetch %f %p'
   recovery_target_time = 'YYYY-MM-DD HH:MM:SS+00'
   recovery_target_action = 'promote'
   ```
5. Start PostgreSQL and watch logs until `database system is ready to accept connections`.
6. Run `pnpm run db:migrate` (no-op if schema matches) and verify table counts + `analytics_events` partitions.
7. Start `web` and `worker`, verify `GET /api/health` returns `200 OK`, and issue an emergency Cloudflare host purge if stale HTML was cached during outage.

---

## 4. Monthly Restore Drill
Run `./scripts/restore-drill.sh` on staging or a fresh temporary database once a month and record the measured elapsed RTO seconds. Target: **< 60 minutes** end-to-end (local logical drill completes in < 30 seconds).
