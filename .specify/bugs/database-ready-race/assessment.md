# Bug Assessment: db.create can create the stanza against the entrypoint's temporary server

- **Slug**: database-ready-race
- **Created**: 2026-11-29
- **Source**: pasted text (found on the scalia-spike VM)
- **Verdict**: valid
- **Severity**: medium

## Report (verbatim or summarized)

On a first start, `psql` right after `pg_isready -U postgres` answered ready failed with `FATAL: the database system is shutting
down`. The image's entrypoint runs a temporary server (socket only) to initialize, stops it, then starts the real server.

## Symptom

db.create waits with pg_isready on the socket, which the temporary server answers, so stanza-create and the first backup can run
while that server shuts down, and db.create is refused. Expected: wait for the real server.

## Reproduction

1. Start a fresh database unit.
2. Run `pg_isready -U postgres` until it answers, then `psql -c ...` at once: it can fail with "shutting down".

## Suspected Code Paths

- `apps/agent/src/exec/database.ts` createDatabase: the readiness argv.

## Root Cause Hypothesis

The temporary init server listens on the unix socket only (listen_addresses=''), and the readiness check used the socket.
Confidence: high.

## Proposed Remediation

**Preferred**: ask readiness over TCP (`pg_isready -h 127.0.0.1`), which only the real server answers.

**Files likely to change**: `apps/agent/src/exec/database.ts`, `apps/agent/test/database.test.ts`.

**Tests to add or update**: db.create calls pg_isready with `-h 127.0.0.1`.

## Risks & Considerations

- None: the real server listens on all addresses in the image's default config.

## Open Questions

- None.
