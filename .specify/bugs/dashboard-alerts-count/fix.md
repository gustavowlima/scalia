# Bug Fix: the Dashboard counts an alert that its Alerts list does not show

- **Slug**: dashboard-alerts-count
- **Fixed**: 2026-11-29
- **Assessment**: ./assessment.md
- **Status**: applied

## Changes
| File | Change | Notes |
|------|--------|-------|
| `apps/api/src/rpc/web-procedures.ts` | modified | `alerts` = services whose newest release failed + VMs that need attention |
| `apps/web/src/features/dashboard/dashboard-screen.tsx` | modified | one "N servers need attention" row when the tile counts servers |
| `apps/api/test/dashboard-alerts.test.ts` | added test | a never-deployed and a deploying service are not alerts |

## Local Verification
- Before the fix the new test failed (expected 2, received 4); after it, it passes with `rpc-metrics-summary.test.ts`.
