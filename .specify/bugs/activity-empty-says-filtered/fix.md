# Bug Fix: Activity says "Nothing matches these filters" for an empty trail

- **Slug**: activity-empty-says-filtered
- **Fixed**: 2026-11-29
- **Assessment**: ./assessment.md
- **Status**: applied

## Changes
| File | Change | Notes |
|------|--------|-------|
| `apps/web/src/features/activity/activity-filters.ts` | modified | `hiddenByFilters(request, trailSize)` |
| `apps/web/src/features/activity/activity-screen.tsx` | modified | uses it with the unfiltered trail size |
| `apps/web/test/activity.test.tsx` | added test | default period with an empty trail is not filtered |

## Local Verification
- The test failed before (no rule existed; the screen said filtered), passes after; apps/web 311 pass.

## Follow-ups
- The T054 note that e2e events (login, deploy) should show was not confirmed: the a11y spec visits Activity before the deploy spec runs.
