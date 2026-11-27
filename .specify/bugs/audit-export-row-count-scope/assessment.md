# Bug Assessment: audit.export compares row counts across all organizations

- **Slug**: audit-export-row-count-scope
- **Created**: 2026-11-27
- **Source**: found while reviewing the export after the per-organization chain fix (self-reported)
- **Verdict**: valid
- **Severity**: high

## Symptom

`audit.export` checks that the number of audit rows equals the number of chain records, counting every organization. Expected: an organization's export depends only on its own records. Observed: a gap in another organization (a row missing its chain record, or the reverse) makes this organization's export refuse with a Conflict. The Conflict text also reveals how many records other organizations hold.

## Reproduction (from the code, confirmed by the test below)

1. Organization A has two chain records, each with an audit row.
2. Organization B has one chain record with no audit row (a gap in B only).
3. `audit.export` for A refuses with "1 audit row(s) have no chain record". Expected: the export of A succeeds.

## Suspected Code Path

- `apps/api/src/rpc/handlers.ts`, `audit.export`: `rows.length !== records.length` over the whole store.

## Root Cause

The gap check was written when the trail was one chain. It was not scoped when chains became per organization. Confidence: high.

## Remediation

Scope the check to the organization. Each row id is the chain hash, so the check is: every chain record of this organization has a row with its hash. Rows without a chain record belong to no organization (they cannot be attributed), so they are not reported to organizations; they remain an operator concern. The Conflict counts only this organization's missing rows.

## Tests

- Failing first: organization A exports successfully while organization B has a gap.
- Keep: a missing row for A's own record refuses A's export, and the message counts A's records only.

## Status (2026-11-27)

- Fixed. The export check counts only the organization's missing rows, and the returned events are only the organization's slice.
- A second defect came out of the same test: `audit.export` returned the events of every organization. It is fixed by the same change (the return value now uses the slice).
- Tests: `apps/api/test/audit-tenant.test.ts` (two new tests, both failed before the fix).
