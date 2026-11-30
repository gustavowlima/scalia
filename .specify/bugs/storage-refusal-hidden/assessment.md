# Bug Assessment: Connect bucket does nothing when the panel refuses the prefix

- **Slug**: storage-refusal-hidden
- **Created**: 2026-11-29
- **Source**: T054 e2e captures (`apps/web/test/e2e/captures.spec.ts`, S12 with data)
- **Verdict**: valid
- **Severity**: medium

## Symptom
In Settings > Backup destination, Connect bucket with an empty "Folder (optional)" leaves the dialog open with no message. The
panel answered `ValidationError { field: "storage", cause: 'prefix "" is not org/project/env/resource', fix: … }`.

## Suspected Code Paths
- `apps/web/src/features/settings/storage-connect-form.tsx`: a refusal goes under its field when `field` names one, and to the
  notice only when `field` is undefined. A `field` the form does not have (`storage`) went to neither.

## Root Cause Hypothesis
The notice condition was `error.field === undefined` instead of "not one of the form's fields". Confidence: high.

## Proposed Remediation
Show the notice for any refusal whose field is not one of the form's fields.

**Tests to add**: `apps/web/test/backup-destination.test.tsx` ("a refusal on a field the form does not have…").

## Out of scope (found on the way)
The form labels the prefix "Folder (optional)", but the panel requires four segments (`org/project/env/resource`). Which side is
right is a storage decision (`apps/api/src/storage`), recorded in specs/002-web/fidelity.md; the refusal now explains it.
