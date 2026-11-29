# Bug Fix: logs show "No log lines" while lines arrive

- **Slug**: logs-empty-with-lines
- **Fixed**: 2026-11-29
- **Assessment**: ./assessment.md
- **Status**: applied

## Changes
| File | Change | Notes |
|------|--------|-------|
| `apps/web/src/features/logs/live-lines.tsx` | modified | `empty` prop, shown while the buffer has no line |
| `apps/web/src/features/logs/logs-screen.tsx` | modified | passes `NoLogLines` to `LiveLines` |
| `apps/web/test/logs-empty.test.tsx` | added test | empty state with no line, gone once a line is on screen |

## Local Verification
- Before the fix the first test failed (empty state not shown by `LiveLines`); after it, `bun test` in apps/web: 311 pass.
