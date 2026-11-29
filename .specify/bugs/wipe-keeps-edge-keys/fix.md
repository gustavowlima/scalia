# Bug Fix: disk.wipe leaves the edge certificates' private keys on disk

- **Slug**: wipe-keeps-edge-keys
- **Fixed**: 2026-11-29
- **Assessment**: ./assessment.md
- **Status**: applied

## Summary

`wipeState` removes `EDGE_CERT_DIR` (`/var/lib/scalia-caddy/tls`) with the rest of the state.

## Changes

| File | Change | Notes |
|------|--------|-------|
| `apps/agent/src/exec/state-disk.ts` | modified | `removeState(EDGE_CERT_DIR)` |
| `apps/agent/test/replica-ops.test.ts` | test updated | the wipe test also expects `EDGE_CERT_DIR` removed (an added expectation; none changed) |

## Local Verification

- The expectation failed before the fix, passes after.
