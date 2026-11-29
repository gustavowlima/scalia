# Bug Fix: a drain can move a replica to another organization's VM

- **Slug**: drain-cross-org-target
- **Fixed**: 2026-11-29
- **Assessment**: ./assessment.md
- **Status**: applied

## Summary

The drain plans targets only among VMs of the drained VM's organization.

## Changes

| File | Change | Notes |
|------|--------|-------|
| `apps/api/src/vms/actions.ts` | modified | `ActionVm.orgId`; drain filters candidates by it |
| `apps/api/src/agent/fleet.ts` | modified | vms carry the record's orgId |

## Local Verification

- deploy-replicas.test.ts "a drain moves only the running replicas of the VM, each with its release": the target was a
  foreign VM before, the organization's worker after. Full suite against scalia_test: 725 pass.

## Deviations from Assessment

None.
