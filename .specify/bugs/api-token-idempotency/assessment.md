# Bug Assessment: a repeated `apiToken.create` makes a second token

- **Slug**: api-token-idempotency
- **Created**: 2026-11-29
- **Source**: `docs/debt.md` (row "`apiToken.create` ignora `idempotencyKey`"), checked against the code
- **Verdict**: valid
- **Severity**: low (a client that retries after a lost answer ends up with two live tokens)

## Symptom

`apiToken.create` ignores `idempotencyKey`: a retry with the same key creates another token with another secret. Only the hash
is kept, so the first secret cannot be returned again. Expected (the row's proposal): a repeat with the same key is refused with
`DuplicateRequest` (already in the contract's common errors) naming the token the first request created.

## Proposed Remediation

**Preferred**: an `idempotency_key` column on `api_token` (unique when set; migration with down.sql), recorded at creation;
`store.apiTokens.byIdempotencyKey`; the handler refuses a key already used. The Postgres `apiTokens` block moves out of
`pg-store.ts` (over the size limit) into `rpc/pg-api-tokens.ts`.

**Tests to add**: the same key twice: the second call is refused with `DuplicateRequest` naming the first id, and one token
exists.
