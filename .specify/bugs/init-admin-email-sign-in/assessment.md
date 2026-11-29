# Bug Assessment: scalia init creates a first administrator who cannot sign in

- **Slug**: init-admin-email-sign-in
- **Created**: 2026-11-29
- **Source**: pasted text (OrbStack multi-machine validation)
- **Verdict**: valid
- **Severity**: high

## Report (verbatim or summarized)

`scalia init --admin-email admin@scalia.e2e` created the administrator. Signing in with that address answered
`400 {"message":"Invalid email","code":"INVALID_EMAIL"}`: Better Auth's sign-in refuses a top-level domain with a digit.

## Symptom

The init's email rule (`^[^\s@]+@[^\s@]+\.[^\s@]+$`, in the CLI plan and in FirstAdminRequest) is looser than the sign-in's, so
init can create an owner who can never sign in, and nobody else can administer the install. Expected: init refuses that address.

## Reproduction

1. `scalia init --admin-email admin@scalia.e2e ...` succeeds.
2. `POST /api/auth/sign-in/email` with that address answers 400 INVALID_EMAIL.

## Suspected Code Paths

- `apps/cli/src/init/plan.ts` EMAIL; `packages/contracts/src/panel-init.ts` EMAIL (two copies of the same loose rule).

## Root Cause Hypothesis

Two hand-written email rules, neither aligned with the sign-in's validation. Confidence: high.

## Proposed Remediation

**Preferred**: one rule, `ADMIN_EMAIL` in the contract, requiring a letters-only top-level domain of 2+ characters; the plan
imports it.

**Files likely to change**: the two files above and `apps/cli/test/init-plan.test.ts`.

**Tests to add or update**: admin@scalia.e2e is refused by the plan.

## Risks & Considerations

- None: a valid address keeps passing.

## Open Questions

- None.
