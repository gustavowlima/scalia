# Bug Assessment: a preview database without storage raises a backup alert every minute

- **Slug**: preview-backup-alert
- **Created**: 2026-11-29
- **Source**: pasted text (OrbStack multi-machine validation, database scenario)
- **Verdict**: valid
- **Severity**: low

## Report (verbatim or summarized)

With a preview database created without backup storage, the panel logged every minute: "backup alert on database …:
backup_stale: no backup has been recorded for this database. Fix: Run the first backup and confirm it completes".

## Symptom

`storeBackupHealth` (apps/api/src/jobs/backup-health.ts) watches every database. A preview database may have no storage
(FR-027), so it never has a backup and the alert can never clear. Expected: no backup alert for a database that has no
backups by design; a preview database with storage is watched.

## Suspected Code Paths

- `apps/api/src/jobs/backup-health.ts` allDatabases.

## Proposed Remediation

**Preferred**: leave out databases of preview environments that have no storage. The existing adapter test seeds
storage-less databases in a standard environment and stays as it is.

**Tests to add**: a preview database without storage is not listed; one with storage is.
