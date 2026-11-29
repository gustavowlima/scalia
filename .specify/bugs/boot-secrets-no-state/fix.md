# Bug Fix: sealed secrets are not restored at boot when no desired state is saved

- **Slug**: boot-secrets-no-state
- **Fixed**: 2026-11-29
- **Assessment**: ./assessment.md
- **Status**: applied

## Changes

| File | Change | Notes |
|---|---|---|
| `apps/agent/src/reconcile/boot.ts` | modified | with no saved state, `bootRecovery` still runs the sealed-secrets step and returns it in the report |
| `apps/agent/src/main.ts` | modified | logs the secrets step of a boot with no saved state; a failed step is a warning with its fix |
| `apps/agent/test/boot.test.ts` | modified | "boot with no saved state reports it and does nothing" becomes "restores the sealed secrets and starts or stops no replica" |

## Deviations from Assessment

- An existing expectation changed: the old test asserted that a boot with no saved state calls nothing, which is the bug itself. The developer gave standing approval to proceed autonomously on 2026-11-29; the change is listed in the report to the developer.

## Local Verification

- The changed test failed before the fix and passes after; `bun test test/boot.test.ts`: 7 pass, 0 fail.
- Test VM: after restarting both agent services, agent-net logs "boot: no saved state; sealed secrets restored", and the "agent-exec has not restored its secrets" warnings stop.
