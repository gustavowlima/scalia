# Bug Assessment: audit.query returns events from other organizations

- **Slug**: audit-cross-org-leak
- **Created**: 2026-11-27
- **Source**: pasted text (developer report, confirmed by reading the code)
- **Verdict**: valid
- **Severity**: critical

## Report (verbatim or summarized)

Developer report: "Audit records carry no organization id, so audit.query can return events from other organizations (cross-tenant leak)."

## Symptom

`audit.query` checks that the caller may read the organization named in the request (`orgId`), then reads every record in the trail and filters only by action, from and to. The trail has no organization on any record, so records from every organization come back. Expected: `audit.query` returns only events of the organization the caller was authorized for. Observed: events of every organization are returned to any caller who can read one organization.

## Reproduction

Not executed yet. The steps below follow from the code (no organization filter exists); the failing test (see Tests) is the first run.

1. Seed two organizations, `org_a` and `org_b`, each with a project and a member.
2. As a member of `org_a`, perform an audited action in `org_b`'s project (for example `project.create` in `org_b`) by another user, so a record is written.
3. As the `org_a` member, call `audit.query` with `orgId: "org_a"`.
4. Observed: the `org_b` event is in the result. Expected: it is not.

Step 2 may need a second principal for `org_b`; the in-memory store seeds one organization today, so the test must add the second org.

## Suspected Code Paths

- `apps/api/src/rpc/handlers.ts:1867-1889` — `audit.query` authorizes on `payload.orgId`, then calls `queryAuditTrail` with `auditFilters(payload)`. `auditFilters` (line 415) carries action, from and to only. No organization filter is applied. This is the leak.
- `apps/api/src/rpc/handlers.ts:1908-1930` — `audit.export` has the same gap: `store.auditChain.list()` returns every organization's records and `exportAuditTrail` exports them all in the window.
- `apps/api/src/audit/query.ts:` `AuditFilters` (lines 9-16) and `matcherFor` (lines 54-70) — no organization field exists, so the filter cannot be expressed today.
- `apps/api/src/server.ts:70-83` — `toAuditRecord` writes `actor`, `action`, `target`, `result`, `at`; no organization. Records written through the sink carry no org.
- `apps/api/src/audit/record.ts` — `recordSuccess` / `recordDenial` take `actor` and `target` only; the call sites never pass the organization.
- `apps/api/src/db/schema.ts:533-543` — `audit_event` has no organization column.

## Root Cause Hypothesis

The audit trail was designed without an organization on each record. The authorization of `audit.query` uses `orgId`, but that value never reaches the record or the filter, so the check authorizes the request and the data returned is unscoped. Confidence: high (both the filter and the record shape are visible in the code).

## Proposed Remediation

**Preferred**: add an organization to every audit record at write time, and filter on it at read time.

1. **Where the org id comes from**: from the authorization ancestry, never from the request body. `authorizeProcedure` already resolves the scope ancestry from the store (the test comment in `rpc.test.ts` says it resolves service → environment → project → organization). The handler records the org it resolved for the call. For `audit.query` and `audit.export`, the org is the one the caller was authorized for, which must equal `payload.orgId`.
2. **How it is stored**: put the org on the record, as `tenantId` in the evlog audit context (an enricher or an explicit field on `AuditFields.context`), and as an `orgId` column on `audit_event` for Postgres. The skill's multi-tenancy guidance applies here: the organization is set on every audit event, and queries always filter by it.
3. **Filter**: `auditFilters` gains `orgId`; `matcherFor` (audit/query.ts) compares `record.event.audit.context.tenantId` to it. `audit.query` and `audit.export` always pass it. The check must be a deny-by-default: a record with no org never matches an org-scoped query.
4. **Chain trade-off**: the hash chain is one global sequence. Filtering by org breaks the link check on an org-only export, because the rows of other organizations are missing. Options:
   - (a) Keep one global chain and make `audit.export` for an org export only that org's rows with a per-row proof that they belong to the global chain. Complicated.
   - (b) One chain per organization (state keyed by org id in `createInMemoryChainState`, and a chain table key by org). Clean export per org; the chain is per tenant, which is the usual model. Preferred.
   - (c) Keep the global chain and let only platform operators export the whole trail. Simplest, but org admins lose export.

**Alternatives**:
- Store the org only in the target (`audit:orgId`) and filter by target prefix. Rejected: many actions target a service, a secret or a VM, so the org is not in the target for most records.

**Existing rows**:
- In memory: records written before the fix have no org. They cannot be assigned an org without editing the record, which would break its hash. Exclude them from every org-scoped query and count them in an operator-only report. In the current code there is no persisted chain (Postgres `auditChain` throws), so no production chain rows exist.
- Postgres: `audit_event` rows exist without the signed fields. A migration adds `org_id` nullable; rows with null org are excluded from `audit.query` and `audit.export`, and the backfill from target ancestry is done only if the ancestry is unambiguous, otherwise they stay operator-only. Migration needs a `down.sql` (ADR-032) and a `_test` database check.

**Files likely to change**:
- `apps/api/src/rpc/handlers.ts` (`auditFilters`, `audit.query`, `audit.export`, the record call sites)
- `apps/api/src/audit/query.ts` (`AuditFilters`, `matcherFor`, `exportAuditTrail`)
- `apps/api/src/audit/record.ts` (org on `AuditSubject`)
- `apps/api/src/audit/pipeline.ts` (per-org chain state, if option b)
- `apps/api/src/server.ts` (`toAuditRecord` keeps the org)
- `apps/api/src/db/schema.ts`, new migration folder with `down.sql` (Postgres path)
- `apps/api/test/audit-query.test.ts`, `apps/api/test/rpc-domains-audit-vms-deploy.test.ts`

**Tests to add or update**:
- Two organizations: a member of `org_a` calls `audit.query` for `org_a` and does not receive the `org_b` event.
- A record with no org is never returned by an org-scoped query.
- `audit.export` for `org_a` does not include `org_b` rows and verifies (depends on the chain option chosen).
- A caller who is not a member of `org_a` is refused with Forbidden and the denial is recorded (already covered in part; keep it).

## Risks & Considerations

- **Security**: this is cross-tenant data exposure. Until fixed, `audit.query` should be treated as internal only. It is not reachable by the web session yet, so the exposure today is limited to the API surface.
- **Breaking change**: `AuditRecord` gains an org field. Old in-memory records without it must be handled as above.
- **Chain design**: choosing option (b) changes the pipeline state from one chain to one per organization. It affects `audit/pipeline.ts`, `verifyChain`, and the export check. Decide before implementing.
- **Migration**: Postgres path needs a reversible migration and must run only against `_test` databases in tests.

## Open Questions

- [NEEDS CLARIFICATION: chain option: (a) global chain with proofs, (b) one chain per organization, or (c) operator-only full export? Recommendation: (b).]
- [NEEDS CLARIFICATION: should existing records with no org be backfilled from target ancestry where unambiguous, or always stay operator-only?]

## Status (2026-11-27)

- Fixed in the in-memory store. Chosen options: (b) one hash chain per organization; existing records without an organization are operator-only (no backfill).
- Organization travels on each audit record's target as `tenantId` (`apps/api/src/audit/tenant.ts`), set from the authorization ancestry in every audited handler (39 sites). `audit.query` filters on it; `audit.export` exports only the organization's slice (`recordsOfOrg`), which verifies on its own.
- Regression tests: `apps/api/test/audit-tenant.test.ts` (failed before with 3 events returned, passes now; plus per-organization chain verification).
- Not done: Postgres `audit_event` has no `org_id` column yet; the migration (with `down.sql`) waits for the test database. Records with an unresolved organization (`""`) are kept but never returned by organization queries.
