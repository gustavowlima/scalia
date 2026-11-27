# storage-and-databases
keywords: storage, s3, database, postgres, backup, restore, pitr, rpo
status: active
updated: 2026-11-27

## current

- Storage connections (`apps/api/src/storage/connection.ts`): `validateStorageConnection` runs write, read, list and delete steps through an injected S3 port. `minimalPolicy` builds the least-privilege policy for a bucket and prefix. Status is `validated` or `failed`.
- Only a validated storage connection can back a managed database outside preview (`connection.ts` comment; ADR-030).
- Managed Postgres (`apps/api/src/databases/create.ts`, `createManagedDatabase`): versions and size classes are listed there; the record never holds the secret value; the connection string is stored as the `DATABASE_URL` secret.
- Restore (`apps/api/src/databases/restore.ts`): point-in-time into a new instance, phases from `RestoreStatus` in `packages/domain/src/states.ts`; a switch needs a `SwitchConfirmation`.
- Backup alerts (`apps/api/src/databases/monitor.ts`, `evaluateBackup`): RPO default 5 minutes (RNF-12).
- Constants marked `PROPOSAL` in code (Postgres versions, `DATABASE_URL` secret name, `RESTORE_RETENTION_DAYS`) are not decided.

## avoid

- Do not restore over a running instance; restore creates a new instance (`restore.ts`).
- Do not back a managed database with a storage connection that is not `validated`.
- Do not store a database password or URL in the record (`create.ts`).
- Per ADR-029 the agent runs only fixed database operations, never panel-supplied SQL. Those operations are not in the agent yet.
