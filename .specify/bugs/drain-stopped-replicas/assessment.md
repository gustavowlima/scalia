# Bug Assessment: a drain is refused on any VM that ever ran a stopped replica

- **Slug**: drain-stopped-replicas
- **Created**: 2026-11-29
- **Source**: pasted text (OrbStack multi-machine validation, T074)
- **Verdict**: valid
- **Severity**: high

## Report (verbatim or summarized)

`scalia vm cordon vm-098fd351` then `scalia vm drain vm-098fd351` on the OrbStack cluster was refused: "replica
01a2258e-…-0 has no release recorded, so its copy cannot be started on another VM". That replica belongs to release 1,
which failed; it is stopped.

## Symptom

The production VmFleet reads `store.replicas.list()` (rpc/pg-store.ts), which returns every replica row (stopped ones
too) with only its id and VM. `drain` (vms/actions.ts) refuses any move without imageDigest and desiredVersion. With
Postgres, every drain of a VM that holds a replica is refused. Expected: the drain moves the replicas that hold work
(placed or running), each with its release.

## Reproduction

1. A VM with a running replica and a stopped replica of a failed release (any VM after one rolled-back deploy).
2. Cordon it, then drain it: refused with "has no release recorded".

## Suspected Code Paths

- `apps/api/src/agent/fleet.ts` `storeFleet` replicas — the store's list.
- `apps/api/src/rpc/pg-store.ts` replicas.list — all rows, id and vm only (kept for logs: web-logs.ts and agent/rpc.ts read
  stopped replicas, so the general list must not change).

## Root Cause Hypothesis

The fleet's replica source was the in-memory store's list, which carries the release; the Postgres list never did and also
keeps stopped rows. Confidence: high.

## Proposed Remediation

**Preferred**: the fleet takes an optional replica source; production passes `drainableReplicas` (deploy/replica-move.ts),
the placed or running replicas from `ReplicaRows.loaded`, which now selects the release's digest and number.

**Files likely to change**: `agent/fleet.ts`, `deploy/replica-rows.ts`, `deploy/replica-move.ts`, `server.ts`, `index.ts`,
`test/deploy-replicas.test.ts`.

**Tests to add**: a cordoned VM with a running replica of the deploying release and a stopped replica of a failed release:
the drain moves the running one only, with its digest and release number.

## Risks & Considerations

- Maintenance and decommission count the VM's replicas through the same fleet source; stopped rows no longer block them.
