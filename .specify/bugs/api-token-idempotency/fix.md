# Bug Fix: a repeated `apiToken.create` makes a second token

- **Slug**: api-token-idempotency
- **Fixed**: 2026-11-29
- **Assessment**: ./assessment.md
- **Status**: applied

## Summary

The create request's `idempotencyKey` is recorded on the token (`api_token.idempotency_key`, unique); a repeat with it is refused
with `DuplicateRequest` naming the token the first request made. The Postgres token block moved to `rpc/pg-api-tokens.ts`, and the
scope mapping to `rpc/pg-scope.ts` (pg-store.ts: 1132 to 1063 lines).

## Changes

| File | Change | Notes |
|------|--------|-------|
| `apps/api/src/rpc/api-token-procedures.ts` | modified | refusal of a used key; key recorded |
| `apps/api/src/rpc/store.ts` | modified | `idempotencyKey`, `byIdempotencyKey`, in-memory version |
| `apps/api/src/rpc/pg-api-tokens.ts`, `pg-scope.ts` | added | moved out of pg-store.ts, with `byIdempotencyKey` |
| `apps/api/src/db/schema.ts`, migration `20261129220000_api_token_idempotency` | added | column, unique constraint, down.sql |
| `apps/api/test/api-token-auth.test.ts`, `pg-store.test.ts` | added tests | the repeat refused; the key round trip |

## Local Verification

- The handler test failed before the fix (a second token was made), passes after; the whole suite passes on the test database
  (752 tests, migration applied).
