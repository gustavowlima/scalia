# Bug Fix: a preview database without storage raises a backup alert every minute

- **Slug**: preview-backup-alert
- **Fixed**: 2026-11-29
- **Assessment**: ./assessment.md
- **Status**: applied

## Changes

| File | Change | Notes |
|------|--------|-------|
| `apps/api/src/jobs/backup-health.ts` | modified | preview databases without storage are not watched |
| `apps/api/test/jobs-adapters.test.ts` | added test | failed before (the storage-less preview database was listed) |

## Local Verification

- The new test failed before the fix; the file's 9 tests pass after.

## Deviations from Assessment

None.
