# Bug Fix: scalia init creates a first administrator who cannot sign in

- **Slug**: init-admin-email-sign-in
- **Fixed**: 2026-11-29
- **Assessment**: ./assessment.md
- **Status**: applied

## Summary

One email rule, `ADMIN_EMAIL` in the contract (letters-only top-level domain), used by the init plan and FirstAdminRequest.

## Changes

| File | Change | Notes |
|------|--------|-------|
| `packages/contracts/src/panel-init.ts` | modified | exports ADMIN_EMAIL; FirstAdminRequest uses it |
| `apps/cli/src/init/plan.ts` | modified | imports ADMIN_EMAIL, drops its copy |
| `apps/cli/test/init-plan.test.ts` | added test | admin@scalia.e2e refused (failed before) |

## Local Verification

- `bun test` in apps/cli: 88 pass.

## Deviations from Assessment

None.

## Follow-ups

- None.
