# Bug Assessment: replicas of a previous registration keep running after the host registers again

- **Slug**: orphan-replicas-after-reenroll
- **Created**: 2026-11-29
- **Source**: phase gate T089 on the test VM (specs/001-foundation-mvp/gate-report.md, observed 2026-11-30)
- **Verdict**: valid
- **Severity**: high (a previous tenant's workload keeps running on a reused host; the VM's own replica gets no metrics)

## Report

A host that ran replicas under a previous registration is installed and registered again, and gets a new VM id. Its 7 old
replica units (`/etc/containers/systemd/<replicaId>.container`, `Description=Scalia replica <id>`) keep running. agent-net logs
"boot: no saved state; ... the panel sends the replicas"; the panel never placed them on the new VM, so it never stops them. The
panel refuses every metrics batch from the VM ("replica X is not on VM Y, so its metrics are not accepted") and those replicas'
log pushes, about once per second, so the VM's legitimate replica gets no metrics either.

## Symptom

After a registration that gives the host a new VM id, the replicas the host already runs are not stopped. Expected: the panel,
which is the source of truth, stops (and removes the unit of) every replica the host runs that it has no record of on that VM,
with a log line naming each one; a replica the panel knows on that VM is never stopped.

## Root Cause

- `apps/api/src/agent/boot-report.ts:35` — the boot report that finishes a registration (`registering` → `ready`) records the
  state and the facts only. The panel never learns what the host already runs, so nothing compares it with its records.
- `packages/contracts/src/vm-operations.ts:17` — `AgentBootReport` carries no replica list, so the panel could not compare even
  if it wanted to.
- `apps/agent/src/main.ts:310` — the agent leaves the decision to the panel ("the panel sends the replicas"), which is right,
  but the panel only ever sends starts for what it places and stops for what it recorded.
- Consequence: `apps/api/src/agent/rpc.ts:74` refuses the whole metrics batch on the first unknown replica (deliberate: a VM
  never writes another VM's series), so the orphans also block the legitimate replica's metrics.

## Where the rule belongs

Options considered:

1. **Agent, at registration**: stop every running replica when the registration reply names another VM id than the stored
   identity. Rejected: a host reinstalled with its state directory wiped and enrolled again with a token bound to its VM
   (spec vm-reenroll) keeps its VM id, and the panel still records its replicas; the agent cannot tell that apart from a new
   VM, so it would stop replicas the panel knows.
2. **Panel, at every boot report**: rejected. A move (`deploy/replica-move.ts`) relocates the row to the target before the
   target copy starts; a boot report from the source in that window would stop the source copy before its replacement runs
   (breaks make-before-break).
3. **Panel, at the boot report that finishes a registration** (chosen). Only a new VM is `registering` (a re-enrolled VM keeps
   its state, `agent/register.ts`), and a `registering` VM receives no replicas (`vms/state.ts isolatesFromScheduling`), so no
   start or move can be in flight on it. The panel compares the replicas the host reports with the replicas it records on that
   VM, and sends `replica.stop` (which stops the unit and removes its Quadlet file, bug replica-stop-keeps-unit) for the others.
   The predicate is pure and lives with `bootReportState` in `vms/state.ts`.

## Proposed Remediation

- `packages/contracts/src/vm-operations.ts`: `AgentBootReport` gains an optional `replicas` (the ids of the replicas the host
  runs), additive: an older agent omits it and nothing is stopped.
- `apps/agent/src/net/boot-report.ts`: the report carries the ids from `replicas.list`; a list that cannot be read leaves the
  field out (the report still goes).
- `apps/api/src/vms/state.ts`: `unknownReplicasAtRegistration(state, reported, recordedOnVm)`.
- `apps/api/src/agent/boot-report.ts`: on the registering report, a warning naming each unknown replica, then `replica.stop`
  for each over the agent link, in the background (the agent's answer does not wait).

**Tests to add**: `apps/api/test/boot-report.test.ts` — the registering boot report of a host that runs an unknown replica and a
known one sends `replica.stop` for the unknown one only; a ready VM's report sends none.

## Out of scope

- The whole-batch metrics refusal stays: once the orphans are stopped, nothing unknown is reported.
- Orphans in restart backoff are not in `replicas.list` (it reports active units only), so they are not reported.
