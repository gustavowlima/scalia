# Bug Assessment: a second certificate order within the validation's lifetime fails

- **Slug**: acme-valid-authorization
- **Created**: 2026-11-29
- **Source**: pasted text (OrbStack, validating spec auto-subdomain)
- **Verdict**: valid
- **Severity**: high

## Report (verbatim or summarized)

The platform wildcard was issued at 12:41 (the edge installed it). The round after a panel restart, at 12:47, failed: "challenge
response https://192.168.139.108:14000/chalZ/… failed".

## Symptom

`issueCertificate` (apps/api/src/domains/acme.ts) presents and answers the challenge of every authorization of the order. An ACME
server reuses a recent validation for the same account: the new order's authorization comes back `valid`, and answering its
challenge again is refused. Let's Encrypt reuses valid authorizations for up to 30 days, so the same failure hits a custom
domain renewed, or a certificate reissued, within that window. Expected: a valid authorization is skipped (RFC 8555 §7.5).

## Suspected Code Paths

- `apps/api/src/domains/acme.ts` issueCertificate, the authorization loop.

## Proposed Remediation

**Preferred**: skip authorizations whose status is `valid`: nothing is presented, published or answered for them.

**Tests to add**: a fake gateway whose authorizations are valid; the presenter is never called and nothing is validated, and the
certificate is issued.
