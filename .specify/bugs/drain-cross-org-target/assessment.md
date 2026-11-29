# Bug Assessment: a drain can move a replica to another organization's VM

- **Slug**: drain-cross-org-target
- **Created**: 2026-11-29
- **Source**: found by the regression test of drain-stopped-replicas, against scalia_test (many organizations)
- **Verdict**: valid
- **Severity**: critical

## Report (verbatim or summarized)

With the drain reading the right replicas, the test's move went to a worker VM of another organization in the test database
instead of the organization's second worker.

## Symptom

`drain` (vms/actions.ts) plans targets from `fleet.vms`, which lists every VM of the panel (`store.vms.list()`), and the
fleet's VM shape has no organization. A drain may start one tenant's replica, with its secrets, on another tenant's VM.
Expected: targets are VMs of the drained VM's organization only.

## Reproduction

1. Two organizations, each with ready worker VMs.
2. Cordon and drain a VM of the first: the plan may pick a worker of the second (round-robin over all workers).

## Suspected Code Paths

- `apps/api/src/vms/actions.ts` drain — workers from all VMs.
- `apps/api/src/agent/fleet.ts` vms — drops the record's orgId.

## Root Cause Hypothesis

The drain was written against the single-organization simulator. Confidence: high (the test picked a foreign VM).

## Proposed Remediation

**Preferred**: `ActionVm` carries `orgId` (optional: the simulator has one organization); the fleet fills it from the VM
record; the drain keeps only candidates of the drained VM's organization.

**Files likely to change**: `apps/api/src/vms/actions.ts`, `apps/api/src/agent/fleet.ts`.

**Tests**: the drain-stopped-replicas test asserts the target is the organization's other worker; it failed with the foreign
VM before this fix.

## Risks & Considerations

- On OrbStack and the Magalu VM there is one organization, so no move crossed tenants there.
