# Bug Fix: Connect bucket does nothing when the panel refuses the prefix

- **Slug**: storage-refusal-hidden
- **Fixed**: 2026-11-29
- **Assessment**: ./assessment.md
- **Status**: applied

## Changes
| File | Change | Notes |
|------|--------|-------|
| `apps/web/src/features/settings/storage-connect-form.tsx` | modified | the notice shows any refusal whose field is not a form field |
| `apps/web/test/backup-destination.test.tsx` | added test | refusal with `field: "storage"` is on screen |

## Local Verification
- Before the fix the new test failed (text not found); after it, `bun test test/backup-destination.test.tsx`: 9 pass.
