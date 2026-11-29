# Bug Fix: two VMs registering at once can get the same WireGuard address or replica block

- **Slug**: vm-address-race
- **Fixed**: 2026-11-29
- **Assessment**: ./assessment.md
- **Status**: applied

## Summary

`vms.allocate` reads the held blocks and addresses, lets registration pick (pure `firstFreeIndex` and `nextVmWgIp`), and inserts
the VM, as one step: in Postgres a transaction under `pg_advisory_xact_lock`, so two panels on one database serialize; in memory
with no await between the read and the write.

## Changes

| File | Change | Notes |
|------|--------|-------|
| `apps/api/src/rpc/store.ts` | modified | `allocate`, `VmHeld`, `AllocationPick`; in-memory version |
| `apps/api/src/rpc/pg-vm.ts` | modified | Postgres version: transaction and advisory lock |
| `apps/api/src/agent/register.ts` | modified | one `allocate` call with the pick |
| `apps/api/test/agent-register.test.ts` | added test | two registrations at once, with both reads held until the second arrives |
| `apps/api/test/pg-store.test.ts` | added test | two allocations at once on Postgres |

## Local Verification

- The registration test failed before the fix (both VMs got 10.200.0.1), passes after.
- The Postgres test passes with the lock and fails with the lock line removed (checked, then restored).

## Deviations from Assessment

The first remedy (unique partial indexes) was dropped: the deploy test fixtures seed every worker with the same block in the
shared test database, and the index refused them. Recorded in the assessment's alternatives.
