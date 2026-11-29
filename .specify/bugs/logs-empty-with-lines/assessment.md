# Bug Assessment: logs show "No log lines" while lines arrive

- **Slug**: logs-empty-with-lines
- **Created**: 2026-11-29
- **Source**: T054 design comparison (specs/002-web/fidelity.md), capture e2e-logs-load-flood.png
- **Verdict**: valid
- **Severity**: low

## Symptom
With an empty last-hour history, the logs screen keeps the "No log lines" empty state above the log area while live lines stream in.

## Suspected Code Paths
- `apps/web/src/features/logs/logs-screen.tsx` rendered `NoLogLines` on `history.data.length === 0`, outside `LiveLines`, which holds the lines on screen.

## Root Cause Hypothesis
The empty state was keyed to the history query alone; live lines never reach that condition. Confidence: high.

## Proposed Remediation
`LiveLines` takes the empty state and shows it in place of the list while its buffer (history plus live) is empty.

**Tests to add**: `apps/web/test/logs-empty.test.tsx`.
