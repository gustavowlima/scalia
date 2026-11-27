# audit
keywords: audit, evlog, trail, chain, drain, otel, logs, export
status: active
updated: 2026-11-27

## current

- Audit uses evlog (`audit`, `signed`, drain pipeline) in `apps/api/src/audit/pipeline.ts`. Only events with an `audit` field reach the sink, and the write is awaited.
- The sink retries its write `SINK_WRITE_ATTEMPTS` (3) times, because `signed()` swallows sink errors (`pipeline.ts`).
- Records form a hash chain (`prevHash`, `hash`). `verifyChain` and `exportAuditTrail` are in `apps/api/src/audit/query.ts`. Query limits: default 100, max 500.
- The chain head is kept in memory for now (`createInMemoryChainState`); the Postgres store is not written yet (`pipeline.ts` comment).
- Action names are declared in `apps/api/src/audit/actions.ts` (for example `deploy.start`, `secret.reveal`, `vm.drain`, `database.restore`).
- Platform logs go out over OTLP through `evlog/otlp` in `apps/api/src/otel.ts` (ADR-034).

## avoid

- Do not drop an audit record silently. A record that fails every retry is a gap in the chain (`pipeline.ts`; residual risk in `specs/001-foundation-mvp/spike.md`).
- Add new action names to `audit/actions.ts`, the single list.
- Do not put secret values in audit or log payloads; agent-side redaction is in `apps/agent/src/exec/redact.ts` (ADR-028).
