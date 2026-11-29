# Bug Assessment: Activity says "Nothing matches these filters" for an empty trail

- **Slug**: activity-empty-says-filtered
- **Created**: 2026-11-29
- **Source**: T054 design comparison (specs/002-web/fidelity.md)
- **Verdict**: valid
- **Severity**: low

## Symptom
With the default filters, an organization with no event reads "Nothing matches these filters" instead of "No activity yet".

## Suspected Code Paths
- `apps/web/src/features/activity/activity-screen.tsx`: `filtered = Object.keys(request).length > 0`, and the default period "Last 7 days" always sends `from`.

## Root Cause Hypothesis
The default period counts as a filter, so the empty trail is never told apart. Confidence: high.

## Proposed Remediation
An empty result is the filters doing only when a filter was sent and the unfiltered trail has events (`hiddenByFilters`).

**Tests to add**: `apps/web/test/activity.test.tsx` (empty trail with the default period).
