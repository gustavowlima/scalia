# Bug Fix: a rolled-back deploy always blames the health check

- **Slug**: deploy-failure-cause
- **Fixed**: 2026-11-29
- **Assessment**: ./assessment.md
- **Status**: applied

## Changes

| File | Change | Notes |
|------|--------|-------|
| `packages/contracts/src/panel.ts` | modified | OperationEvent `error?: { cause, fix }` |
| `apps/api/src/rpc/operation-watch.ts` | modified | the event carries the stored error |
| `apps/cli/src/client.ts`, `apps/cli/src/rpc-client.ts` | modified | onPhase gets the error |
| `apps/cli/src/commands/deploy.ts` | modified | follow keeps the error; rolledBack prints it |
| `apps/api/test/operation-watch.test.ts` | added test | the rolled-back event carries the error (failed before) |
| `apps/cli/test/commands.test.ts` | added test | the deploy prints the recorded cause and fix (failed before) |

## Local Verification

- Both tests failed before and pass after; the existing watch and CLI tests are unchanged and pass.

## Deviations from Assessment

None.
