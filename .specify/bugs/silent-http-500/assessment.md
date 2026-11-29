# Bug Assessment: a request that fails in the panel is answered 500 and logged nowhere

- **Slug**: silent-http-500
- **Created**: 2026-11-29
- **Source**: e2e of spec control-install (an agent's registration through the HA panel answered 500)
- **Verdict**: valid
- **Severity**: medium (no data loss, but a production failure cannot be diagnosed)

## Report

`POST /agent/register` through the HA panel answered 500 after 1.1 s; the proxy logged the status, the panel's journal had no
line at all. The token was claimed and no VM row was written.

## Symptom

`makeServerLayer` serves with `disableLogger: true` (one line per request is noise), and nothing else logs a failed request:
a defect or an unhandled error becomes a 500 with no trace. Expected: every failed request is logged with its cause.

## Suspected Code Paths

- `apps/api/src/server.ts:makeServerLayer` — `HttpRouter.serve(..., { disableLogger: true })`, no other logging.

## Proposed Remediation

**Preferred**: a server middleware that logs only failed requests (`Effect.logError` with the cause, interrupts excepted) and
leaves successful ones unlogged.

**Files likely to change**: `apps/api/src/server.ts`, a test in `apps/api/test/`.

**Tests to add**: a request that dies is logged with its cause; one that succeeds is not.
