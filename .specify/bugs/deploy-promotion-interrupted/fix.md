# Bug Fix: a deploy longer than 30 s leaves its release deploying

- **Slug**: deploy-promotion-interrupted
- **Fixed**: 2026-11-29
- **Assessment**: ./assessment.md
- **Status**: applied

## Summary

The engine and the release's settlement run as one uninterruptible step; the CLI waits for deploy and rollback as long as
it watches an operation.

## Changes

| File | Change | Notes |
|------|--------|-------|
| `apps/api/src/deploy/deploy-run.ts` | modified | `runEngine(store, steps, operation, settle, from?)`, uninterruptible; resumeOpenDeploys settles through it |
| `apps/api/src/rpc/handlers.ts` | modified | deploy.start and deploy.rollback pass their settlement (no net growth) |
| `apps/cli/src/rpc-client.ts` | modified | deploy.start and deploy.rollback calls use WATCH_TIMEOUT |
| `apps/api/test/rpc-domains-audit-vms-deploy.test.ts` | added test | caller interrupted during scaleNew; release ends live (failed before: deploying) |

## Local Verification

- The new test failed before the fix with `deploying`, passes after; the file's 8 tests pass.
- The CLI timeout has no automated test: a 30 s wait has no place in the suite. Checked on OrbStack with a deploy over 30 s.

## Deviations from Assessment

None.
