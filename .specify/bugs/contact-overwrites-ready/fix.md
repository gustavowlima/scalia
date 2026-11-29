# Bug Fix: the link's contact write puts a fresh VM back to registering

- **Slug**: contact-overwrites-ready
- **Fixed**: 2026-11-29
- **Assessment**: ./assessment.md
- **Status**: applied

## Summary

`vms.touch(vmId, at)` writes only `lastSeenAt` (Postgres: one `UPDATE vm SET last_seen_at`); `recordContact` uses it. The Postgres
`vms` block moved from `pg-store.ts` (over the size limit) to `pg-vm.ts` (`vmsOf`).

## Changes

| File | Change | Notes |
|------|--------|-------|
| `apps/api/src/rpc/store.ts` | modified | `touch` in the interface and the in-memory store |
| `apps/api/src/rpc/pg-vm.ts` | modified | `vmsOf(run)` with `touch` |
| `apps/api/src/rpc/pg-store.ts` | modified | `vms: vmsOf(run)` (file shrinks) |
| `apps/api/src/agent/contact.ts` | modified | `recordContact` calls `touch` |
| `apps/api/test/agent-contact.test.ts` | added test | a contact whose read predates a state change keeps the change |
| `apps/api/test/pg-store.test.ts` | added test | `touch` writes only the last contact |

## Local Verification

- The new contact test failed before the fix (`cordoned` written back), passes after; `pg-store.test.ts` passes on scalia-ctl.
- e2e: after the panel restart, w3 went to `ready` and stayed.
