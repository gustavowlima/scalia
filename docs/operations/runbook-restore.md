# Runbook: restore a database to a point in time

Status: **partial**. The CLI has `scalia restore --db <database> --at <time>` and `scalia restore confirm <id>`. The API has the procedures `database.restore`, `restore.confirm` and `restore.discard` (wired; T068). The CLI has no command for discard yet, and the job cannot be read back after the request. The durable executor that resumes a job after a restart does not exist yet (T068). This runbook describes the flow defined in `apps/api/src/databases/restore.ts`.

## Prerequisites

- The organization needs a validated storage connection (ADR-030). A non-preview database already requires one at creation (`apps/api/src/databases/create.ts`). The restore procedure does not check the connection yet (T068).
- The restore uses PITR: continuous WAL, with an RPO of up to 5 minutes (ADR-014). A restore can go back up to 7 days. The window is a provisional value in `restore.ts`.
- Restoring the panel itself (RNF-13) is a different procedure and is not covered here.

## Phases

`pending` → `restoring` → `validating` → `awaiting_confirmation` → `switched` or `discarded`

1. `pending`: the request is created with the database, the point in time, and the new instance. The time must be ISO 8601, cannot be in the future, and cannot be before the window.
2. `restoring`: pgBackRest restores into the new instance at the requested time. The current database does not change.
3. `validating`: the new instance goes through the checks. If they pass, the job moves to `awaiting_confirmation`.
4. `awaiting_confirmation`: waits for a person to confirm.
5. `switched`: the environment points to the new instance.
6. `discarded`: the new instance is removed. The current database does not change.

## Step by step

1. Request the restore: `scalia restore --db <database> --at <YYYY-MM-DDTHH:MM:SSZ>`. The output shows the id and the phases. Nothing is switched.
2. Wait for `awaiting_confirmation`. There is no command to read the job after the request yet.
3. Confirm: `scalia restore confirm <id>`. It asks for confirmation; `--yes` skips the prompt. The switch requires explicit confirmation, recorded with the name of the person who confirmed.
4. If the result is not usable, discard it with the `restore.discard` procedure. It is allowed from `validating` or `awaiting_confirmation`. There is no CLI command for it yet.

If a step fails, the job stays in the phase it was in, and a later call resumes it. When validation fails, the job is in `validating`, and it can be discarded from there at once or validated again.

## If the panel restarts in the middle

- Each completed phase is stored with the job (`restore_job.completed`). A completed phase does not run again.
- A step that was interrupted or failed stays in the previous phase. A resume continues from there.
- The resume itself (`resumeOpenRestores` in `apps/api/src/databases/resume.ts`) runs the automatic steps of every open job. It is not started at boot yet: the restore driver that runs `pgBackRest` on the agent does not exist (T068). ADR-018 requires durable execution for restore.

## Expected time

Without a replica, the RTO is the time of a PITR restore, about 2 hours, depending on database size (ADR-029).

## Pending on this page

- Restore does not check the storage connection yet (T068).
- No CLI command reads a job, or discards one (`restore.discard` exists only as RPC).
- Resume at boot needs the restore driver on the agent (T068).
- Restore test to one minute before the target (T071) and the weekly restore test (RF-44, phase 3).
