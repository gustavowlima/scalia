# Bug Assessment: the Activity person filter never matches

- **Slug**: activity-person-filter
- **Created**: 2026-11-29
- **Source**: found while assessing activity-empty-says-filtered
- **Verdict**: valid
- **Severity**: medium

## Symptom
Choosing a person on Activity always returns an empty list.

## Suspected Code Paths
- `apps/api/src/audit/query.ts` matcher compared `audit.actor.id` with the filter, while `toAuditEvent` lists the actor as `type:id` and the web sends that value back (`optionsOf(all.events, "actor")`).

## Root Cause Hypothesis
Two forms of the same actor across the wire. Confidence: high.

## Proposed Remediation
The matcher accepts the `type:id` form audit.page lists (one `actorOf` for both), and keeps the bare id other callers send.

**Tests to add**: `apps/api/test/audit-query.test.ts`.
