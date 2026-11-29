# Bug Assessment: a replica starts on an address another running replica holds

- **Slug**: replica-duplicate-ip
- **Created**: 2026-11-29
- **Source**: phase gate T089 on the test VM (Ubuntu 24.04, Podman 4.9)
- **Verdict**: valid
- **Severity**: medium (traffic reaches the wrong container; seen in 2 of 144 gate rounds)

## Report

Seven replica units on one network, three with `IP=10.96.0.35` and two with `IP=10.96.0.34`, all active. They were left by the
old agent before bug replica-stop-keeps-unit was fixed. Podman 4.9 does not refuse a static IP already in use on the network, so
ARP flaps between containers and a request to 10.96.0.35 sometimes gets no answer.

## Symptom

`replica.start` starts a unit whose `IP=` a running replica already holds. Expected: refused, naming the replica that holds it.

## Suspected Code Paths

- `apps/agent/src/exec/replica-ops.ts:checkReplicaStart` — checks the unit, the image and the signature, not the address.

## Proposed Remediation

**Preferred**: in `checkReplicaStart`, read the `IP=` of the unit and of every other running replica's installed unit; refuse
when one matches. The panel allocates distinct addresses to live replicas, so only a leftover can match.

**Files likely to change**: `apps/agent/src/exec/replica-ops.ts`, `apps/agent/test/replica-ops.test.ts` (a scenario field for
other installed units).

**Tests to add**: a running replica holding the address refuses the start, names it, and nothing starts.
