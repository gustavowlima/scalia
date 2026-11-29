# Bug Assessment: a fresh edge never starts Caddy, so no domain is served or certified

- **Slug**: edge-caddy-first-config
- **Created**: 2026-11-29
- **Source**: pasted text (OrbStack multi-machine validation)
- **Verdict**: valid
- **Severity**: high

## Report (verbatim or summarized)

After `scalia domain verify`, the first certificate failed: "1 edge(s) did not confirm the HTTP-01 response". The edge agent
logged `caddy.reload refused: ... dial unix /run/caddy/admin.sock: connect: no such file or directory`.

## Symptom

scalia-caddy.service has `ConditionPathExists=/var/lib/scalia-exec/caddy/config.json`, so on a fresh edge Caddy does not run.
The first caddy.reload writes that file and runs `caddy reload` against the admin socket, which does not exist; the agent puts the
previous file back (none), so Caddy never starts. Expected: the first config starts Caddy.

## Reproduction

1. A newly registered edge (no config.json, Caddy inactive).
2. Any caddy.reload (a route or an ACME challenge): refused with the admin socket missing.

## Suspected Code Paths

- `apps/agent/src/exec/caddy.ts` applyCaddyConfig.

## Root Cause Hypothesis

The apply assumed a running Caddy. Confidence: high.

## Proposed Remediation

**Preferred**: when the reload fails and the admin socket is absent, validate the config (`caddy validate`) and start the unit;
a config Caddy refuses is still put back.

**Files likely to change**: `apps/agent/src/exec/caddy.ts`, `apps/agent/test/caddy-operation.test.ts`.

**Tests to add or update**: with no running Caddy, the apply validates and starts the unit.

## Risks & Considerations

- A running Caddy that refuses a config keeps the old behaviour: the socket exists, so the unit is not started.

## Open Questions

- None.
