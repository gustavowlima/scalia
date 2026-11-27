# Bug Assessment: audit.query and audit.export return nothing

- **Slug**: audit-sink-empty-trail
- **Created**: 2026-11-27
- **Source**: pasted text (developer report, confirmed by reading the code)
- **Verdict**: valid
- **Severity**: high

## Report (verbatim or summarized)

Developer report: "Audit trail is empty for audit.query and audit.export. The audit sink in apps/api/src/server.ts (around lines 138-140, installAuditDrain) calls store.audit.append(toAuditRecord(ctx)) but never store.auditChain.append(ctx); audit/query.ts and handlers.ts (audit.query, audit.export, around lines 1880-1910) read store.auditChain.list()."

## Symptom

Every audit event is recorded in `store.audit` (the rows the contract reads), but `audit.query` and `audit.export` read `store.auditChain`, which is never written. Expected: an event written by a procedure appears in `audit.query` and is included in `audit.export`, with the hash chain verified. Observed: both return an empty trail (`audit.export` may refuse with a row/chain count mismatch once `store.audit` has rows).

## Reproduction

Not executed yet. The steps below are the expected behavior from reading the code; the failing test (see Tests) is the first run.

1. Start the server with the in-memory store (no `SCALIA_DB_URL`).
2. Call a procedure that records an audit event, for example `project.create` as an admin.
3. Call `audit.query` for the same organization with no filters.
4. Observed: empty list. Expected: the `project.create` event.
5. Call `audit.export` for a window that contains the event: observed the Conflict "audit row(s) have no chain record" (rows exist in `store.audit`, none in `store.auditChain`).

## Suspected Code Paths

- `apps/api/src/server.ts:138-140` — the sink calls only `store.audit.append(toAuditRecord(ctx))`. It never calls `store.auditChain.append(ctx)`. This is the cause.
- `apps/api/src/server.ts:70-83` — `toAuditRecord` maps the drain context to the contract row. It is the only place the sink builds a row, so the fix must keep the full `ctx` for the chain.
- `apps/api/src/rpc/handlers.ts:1880` and `:1910` — `audit.query` and `audit.export` read `store.auditChain.list()`. They are correct to read it; the write side is missing.
- `apps/api/src/rpc/store.ts:360-366` — in-memory `auditChain.append` / `list` exist and work.
- `apps/api/src/rpc/pg-store.ts:909-920` — Postgres `auditChain` throws on both append and list ("not stored in Postgres yet"). Not the cause of this bug, but the same fix path will hit it when Postgres is used.
- `apps/api/src/audit/pipeline.ts` — `installAuditDrain` and `createInMemoryChainState` are used by the sink. Not changed by the fix.

## Root Cause Hypothesis

The audit sink was wired to persist only the contract row (`store.audit`) and the wiring that feeds `store.auditChain` (the whole hashed record, needed by `verifyChain` and `exportAuditTrail`) was left out when `audit.query` and `audit.export` were connected. Confidence: high. It is confirmed by reading the sink and both handlers; the `rpc-domains-audit-vms-deploy` tests did not catch it because they seed `auditChain` directly instead of going through the sink.

## Proposed Remediation

**Preferred**: in the sink, append the whole drain context to `auditChain` as well as the row to `audit`:

```ts
const drain = installAuditDrain(async (ctx) => {
  await store.auditChain.append(ctx);
  await store.audit.append(toAuditRecord(ctx));
}, createInMemoryChainState());
```

Extract the sink into an exported function (for example `auditSinkFor(store)`) so a test can call it without starting the server. Keep the order: chain first, row second, so `audit.export`'s row-count check never sees a row without its chain record after a partial failure.

**Alternatives**:
- Make `toAuditRecord` take the store and write both in one place. Same effect, one more place to forget; not preferred.
- Drop `store.audit` and derive the contract rows from `auditChain` on read. Removes the duplicate, but changes the Postgres plan (the `audit_event` table is the planned source of truth). Larger change; defer.

**Files likely to change**:
- `apps/api/src/server.ts`
- `apps/api/test/audit-sink.test.ts` (new)

**Tests to add or update**:
- Sink test: call the exported sink with a signed drain context; assert `store.auditChain.list()` has one record and `store.audit.list()` has one row.
- End-to-end in-memory test: run `project.create` through the handler with the sink installed, then `audit.query` returns that event and `audit.export` verifies the chain (`ok: true`).
- Regression: `audit.export` with rows but no chain record still refuses (the existing Conflict path keeps working).

## Risks & Considerations

- The fix changes the sink's write order. If `auditChain.append` fails, `store.audit` gets no row, which is the safe direction.
- Postgres `auditChain` still throws. Enabling this fix with `SCALIA_DB_URL` set makes every audited procedure fail in the sink (the drain wraps retries, so the failure is visible in logs). Either implement Postgres `auditChain` first, or keep the fix behind the in-memory store. This is the main blocker for the Postgres path.
- No personal data is added; the chain record already exists in memory.

## Open Questions

- [NEEDS CLARIFICATION: should the Postgres `auditChain` (needs signed-field columns on `audit_event`) be done in the same change, or is this fix in-memory only until the schema migration lands?]

## Status (2026-11-27)

- Fixed in the in-memory store. Regression test: `apps/api/test/audit-sink.test.ts` (failed before, passes now).
- The sink now writes the contract row first, then the chain record (`auditSinkFor` in `apps/api/src/server.ts`). Row first keeps audit rows when the Postgres chain is missing; a gap is detected by `audit.export` as a Conflict.
- Not done: Postgres `auditChain` still throws (needs signed-field columns on `audit_event` and a migration). The test database `127.0.0.1:55432` was not reachable, so no migration was run.
