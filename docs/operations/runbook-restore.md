# Runbook: restore a database to a point in time

Status: **partial**. The CLI has `scalia restore --db <database> --at <time>` and `scalia restore confirm <id>`, but the live CLI client refuses the first one today ("restore is not offered by the panel yet", `apps/cli/src/rpc-client.ts`), so no restore can be requested from the CLI. The API procedures `database.restore`, `restore.confirm` and `restore.discard` are wired (T068), but the panel runs with no restore driver (`defaultPorts` in `apps/api/src/rpc/handlers.ts`). A request therefore stops at `restoring` with a conflict and the job stays `pending`, until the agent link exists (T028). The CLI has no command to read a job or to discard one. This runbook describes the flow defined in `apps/api/src/databases/restore.ts`.

## Prerequisites

- A non-preview database needs a validated storage connection (ADR-030). Creation enforces it (`apps/api/src/databases/create.ts`). The restore procedure does not check the connection yet (T068).
- The restore uses PITR: continuous WAL, with an RPO of up to 5 minutes (ADR-014). A restore can reach back up to 7 days (`RESTORE_RETENTION_DAYS` in `restore.ts`, a provisional value). The point in time must be ISO 8601, not in the future, and not before the window.
- The restore driver runs the agent operations through the agent transport. That link is T028 and does not exist yet.
- Restoring the panel itself (RNF-13) is a different procedure and is not covered here.

## Phases

`pending` → `restoring` → `validating` → `awaiting_confirmation` → `switched` or `discarded`

1. `pending`: the job is stored with the database, the point in time and the new instance. The restore id is also the instance id.
2. `restoring`: the agent runs pgBackRest to restore into the new instance at the point in time, then starts it. The current database does not change.
3. `validating`: the agent checks the new server. It passes only when the server answers on its socket and is out of recovery (promoted). The check is retried about once a second for about a minute (`DEFAULT_CHECK_SCHEDULE`). A failed validation leaves the job in `validating`.
4. `awaiting_confirmation`: waits for a person to confirm.
5. `switched`: the job is marked switched. The driver's switch sends nothing to the agent, and no code repoints the environment yet.
6. `discarded`: the agent removes the new instance. The current database does not change.

The state machine allows `discarded` only from `validating` or `awaiting_confirmation`.

## Step by step

1. Request the restore: `scalia restore --db <database> --at <YYYY-MM-DDTHH:MM:SSZ>`. It prepares the restore and shows its id and phases. Nothing is switched. Today the CLI refuses this step (see Status).
2. The request runs the automatic phases in the same call. It returns when the job is at `awaiting_confirmation`, or with a conflict that names the failed step and the fix. There is no CLI command to read the job afterwards. The API has `restore.list`, but no CLI command calls it.
3. Confirm the switch: `scalia restore confirm <id>`. It asks for confirmation; `--yes` skips the prompt. Without a terminal and without `--yes`, it refuses. The call is the explicit confirmation. The audit entry records the user id of the caller.
4. To discard, call the `restore.discard` procedure. It is allowed from `validating` or `awaiting_confirmation`. There is no CLI command for it yet.

A failed step leaves the job in the phase before it. A failed validation moves the job to `validating`, where it can be discarded. Nothing re-runs a validation yet: that happens only through the resume, which is not started (see below).

## If the panel restarts in the middle

- Each completed phase is stored with the job (`restore_job.completed`), and a completed phase never runs again.
- An interrupted or failed step leaves the job in the phase before it. A resume continues from there.
- `resumeOpenRestores` in `apps/api/src/databases/resume.ts` continues every open job from its stored phase. It is not started at boot: the boot hook and the agent link do not exist (T068, T028). ADR-018 requires that a restart does not leave a restore half-done. Phase 1 meets that with phased reconcilers; DBOS comes in phase 2.

## A point inside an interval with no WAL

When the object store cannot be reached for long enough, pgBackRest drops the WAL queue so that the database keeps serving (spec 005-database-backup-reliability).
The repository then has no WAL from the first dropped segment until a full backup finishes after it. The panel keeps that interval on the database
(`wal_gap_from`, `wal_gap_to`) and raises `wal_dropped` while it is open. `database.restore` refuses a point in time inside it, before it creates a restore
or sends anything to the agent, and says the times that are possible: before the start of the interval, or at or after the end of the closed one. While it
is still open the fix is to restore the storage connection and run a full backup. The interval closes by itself when that backup finishes.

## Expected time

Without a replica, the RTO is about 2 hours, depending on database size (ADR-029, "Padrão" row).

## Pending on this page

- T068: the restore does not check the storage connection; the resume is not started at boot; no CLI command reads or discards a job (`restore.discard` is RPC only); the CLI request is refused by the client; the restore driver is not configured in the panel.
- T028: the agent link that the restore driver needs.
- T071: the restore test to one minute before the target. The VM test so far used a target between two batches. The weekly restore test is RF-44, phase 3.
