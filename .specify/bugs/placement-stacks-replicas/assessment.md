# Bug Assessment: a release's replicas land on one worker

- **Slug**: placement-stacks-replicas
- **Created**: 2026-11-29
- **Source**: pasted text (OrbStack multi-machine validation)
- **Verdict**: valid
- **Severity**: high

## Report (verbatim or summarized)

On the OrbStack cluster (two equal workers, 8 CPUs and 5992 MB each), the first deploy of a 2-replica service spread its
replicas (one per worker). Every later deploy put both replicas of the new release on one worker: release 7 both on w1,
release 8 both on w2. Losing that worker takes the whole service down.

## Symptom

Expected (RF-23): replicas spread across worker VMs first. Observed: once the live release has a replica on every worker,
each new replica goes to the first worker listed.

## Reproduction

1. Deploy a 2-replica service of a named class (small) on two equal workers: one replica per worker.
2. Deploy again: both replicas of the new release are placed on the same worker.

## Suspected Code Paths

- `apps/api/src/scheduler/schedule.ts` `place` — the spread key is a set: a VM holding one replica of the service and a VM
  holding three tie.
- `apps/api/src/deploy/replica-start.ts` `slotsOf` — a loaded replica holds `service.memoryMb` and `cpuMillicores`, which only
  the custom class records; a named class holds 0, so free capacity never breaks the tie (and the scheduler can overcommit).

## Root Cause Hypothesis

Two causes together. The live release's replicas mark every worker as used, so the yes/no spread key ties; the tie-break on
free memory cannot decide because named-class replicas count as 0 MB. Confidence: high (vm capabilities equal; replica rows
show the pattern; service.memory_mb is null for class small).

## Proposed Remediation

**Preferred**: the spread key counts the service's replicas per VM (fewest first); `slotsOf` sizes each loaded replica by its
class through `sizingOf`, as a new replica is sized.

**Files likely to change**: `apps/api/src/scheduler/schedule.ts`, `apps/api/src/deploy/replica-start.ts`,
`apps/api/src/deploy/replica-rows.ts` (select the class), `apps/api/test/scheduler.test.ts`, a new `replica-slots.test.ts`.

**Tests to add**: equal workers with usedVmIds [a, b, a] place on b; a loaded small replica takes 512 MB and 500 mCPU off its VM.

## Risks & Considerations

- Capacity now counts named-class replicas, so a VM that was silently overcommitted refuses new replicas with the
  scheduler's cause. That is the intended behavior.
- Databases place through the same `slotsOf` (databases/provision.ts) and benefit from the same accounting.
