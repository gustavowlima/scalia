# Bug Assessment: a failed restore validation could not be discarded

- **Slug**: restore-failed-validation-phase
- **Created**: 2026-11-27
- **Source**: found while writing the restore resume (self-reported)
- **Verdict**: valid
- **Severity**: high

## Symptom

When the validation of a restored instance fails, the job stays in `restoring`. From `restoring` the state machine allows only `validating`, so `restore.discard` is refused and the instance cannot be removed without retrying the validation first. Expected: a failed validation leaves the job in `validating`, where it can be discarded.

## Cause

`applyRestoreStep` returned the job unchanged when the validation failed (`apps/api/src/databases/restore.ts`). The job's phase is the last completed phase, so it stayed in `restoring`. An existing test titled "a failed validation keeps the restore in validating, where it can be discarded" asserted `restoring`, which encoded the bug; it passed only because it validated again before discarding.

## Fix and tests

- The failed validation returns the job in `validating`.
- A step may run again in the phase it failed in, so a validation can be retried.
- New test: discarding straight after a failed validation (failed before the fix).
- The wrong assertion now expects `validating`.
- Test file: `apps/api/test/databases.test.ts`.
