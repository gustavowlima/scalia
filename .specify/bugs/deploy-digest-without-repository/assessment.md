# Bug Assessment: deploying a bare digest from the web shows "Something went wrong"

- **Slug**: deploy-digest-without-repository
- **Created**: 2026-11-29
- **Source**: pasted text (web review; Playwright `deploy.spec.ts` failed at "Live")
- **Verdict**: valid
- **Severity**: high

## Report (verbatim or summarized)

The SC-001 e2e types `sha256:<64 hex>` and gets the generic alert "Something went wrong in the panel". The trace has no
`deploy.start` request: it failed in the browser.

## Symptom

DeployImageForm splits `repository@digest`; with no `@` the repository is "". Since spec 003, DeployStartRequest requires a
repository matching RepositoryField, so the RPC client refuses to encode the request, and the form shows the generic error.
Expected: the field says the repository is missing and how to type the reference.

## Reproduction

1. Open a service, Deploy image, type `sha256:` and 64 hex characters, submit.
2. The generic alert appears; no request is sent.

## Suspected Code Paths

- `apps/web/src/features/services/deploy-view.tsx` submit: submits an empty repository.

## Root Cause Hypothesis

Spec 003 made the repository required in the contract; the form kept accepting a bare digest. Confidence: high (no request in
the trace; the e2e input is a bare digest).

## Proposed Remediation

**Preferred**: refuse a reference with no repository on the field, before any request, naming the form repository@sha256:….
The e2e types a full reference, as spec 003 requires.

**Files likely to change**: `deploy-view.tsx`, `apps/web/test/service-overview.test.tsx`, `apps/web/test/e2e/deploy.spec.ts`.

**Tests to add or update**: a bare digest is refused on the field and nothing is submitted.

## Risks & Considerations

- None.

## Open Questions

- None.
