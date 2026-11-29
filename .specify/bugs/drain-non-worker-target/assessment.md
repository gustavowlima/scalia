# Bug Assessment: a drain moves replicas to edge or control VMs

- **Slug**: drain-non-worker-target
- **Created**: 2026-11-29
- **Source**: pasted text (OrbStack multi-machine validation, T074)
- **Verdict**: valid
- **Severity**: high

## Report (verbatim or summarized)

Draining worker vm-098fd351 on the OrbStack cluster moved its replica to vm-9fe7065d, the edge VM (roles ["edge"]). The
replica ran there and served, but the edge is not a worker: app replicas share the host with Caddy and the TLS keys.

## Symptom

`planDrain` (apps/api/src/vms/drain.ts) takes every VM outside the drain set as a target, whatever its roles. The scheduler
(scheduler/schedule.ts) places replicas only on worker VMs. Expected: a drain moves replicas only to worker VMs.

## Reproduction

1. A worker with a replica, another worker and an edge VM in one organization.
2. Cordon and drain the first worker: the round-robin may pick the edge (it did: the edge came first in the list).

## Suspected Code Paths

- `apps/api/src/vms/drain.ts` planDrain — `targets` has no role filter.

## Root Cause Hypothesis

The planner was written against the simulator, whose VMs are all workers. Confidence: high.

## Proposed Remediation

**Preferred**: targets are VMs outside the drain set with the worker role.

**Files likely to change**: `apps/api/src/vms/drain.ts`, `apps/api/test/drain.test.ts`.

**Tests to add**: a drain set with an edge and a control VM: every move goes to the worker.

## Risks & Considerations

- The web drain preview (rpc/web-vm.ts) uses the same planner, so it now also reports no target when only edges remain.
