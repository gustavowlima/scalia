# Bug Fix: the Activity person filter never matches

- **Slug**: activity-person-filter
- **Fixed**: 2026-11-29
- **Assessment**: ./assessment.md
- **Status**: applied

## Changes
| File | Change | Notes |
|------|--------|-------|
| `apps/api/src/audit/query.ts` | modified | `actorOf`, used by the matcher and by `toAuditEvent` |
| `apps/api/test/audit-query.test.ts` | added test | `user:usr_2` matches 2 records, `service:usr_2` none |

## Local Verification
- Before: expected 2, received 0. After: audit suites 22 pass; api and web typecheck clean; biome ci clean.
