# Bug Fix: a second certificate order within the validation's lifetime fails

- **Slug**: acme-valid-authorization
- **Fixed**: 2026-11-29
- **Assessment**: ./assessment.md
- **Status**: applied

## Changes

| File | Change | Notes |
|------|--------|-------|
| `apps/api/src/domains/acme.ts` | modified | a `valid` authorization is skipped |
| `apps/api/test/support/acme-fakes.ts` | modified | `validAuthorizations` option on the fake gateway |
| `apps/api/test/acme-issue.test.ts` | added test | nothing presented or answered for a valid authorization (failed before) |

## Local Verification

- The new test failed before the fix; the ACME tests (21) pass after.
- OrbStack: the panel's wildcard round after a restart issues again with Pebble's reused authorization.

## Deviations from Assessment

None.
