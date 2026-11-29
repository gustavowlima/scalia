# Bug Assessment: a rollback after a partial traffic shift leaves an edge on the stopped replicas

- **Slug**: rollback-keeps-new-route
- **Created**: 2026-11-29
- **Source**: `docs/debt.md` (row "Rollback depois de um shift parcial não recarrega a borda"), checked against the code
- **Verdict**: valid
- **Severity**: medium (requests to that edge fail until the next reload)

## Symptom

`shiftTraffic` reloads each edge in turn. When one edge accepts the new routes and a later one refuses, the step fails and the
engine rolls back: `rollbackProgram` (`apps/api/src/deploy/replica-start.ts`) stops the new replicas but never reloads the
edges, so the edge that accepted keeps pointing at stopped replicas. Expected: the rollback sends the edges the routes of the
release that keeps serving.

## Proposed Remediation

**Preferred**: after stopping the replicas, `rollbackProgram` calls `routeServiceTraffic` for an exposed service. The rolled-back
replicas are marked stopped, so `hostTargetsOf` routes the live release. An edge that refuses again is logged, not a failed
rollback: it still serves the live release.

**Tests to add**: the rollback of an exposed service sends `caddy.reload` to its edge after the `replica.stop`.
