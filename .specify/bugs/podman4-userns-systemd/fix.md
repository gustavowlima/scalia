# Bug Fix: on Podman 4.9 a replica started by systemd is refused by UserNS=auto

- **Slug**: podman4-userns-systemd
- **Fixed**: 2026-11-29
- **Assessment**: ./assessment.md
- **Status**: applied

## Summary

`CONTAINER_USERNS = "auto:size=65536"` is rendered for replicas and managed databases; the unit rule and the flag check accept it
and plain `auto` (units installed before). `install.sh` requires Podman 4.4 again, and refuses an existing `containers` range
smaller than 4194304 ids (each replica now takes exactly 65536).

## Changes

| File | Change | Notes |
|------|--------|-------|
| `packages/contracts/src/replica-unit.ts` | modified | `CONTAINER_USERNS`, render and rule |
| `apps/agent/src/exec/postgres.ts` | modified | database unit uses the constant |
| `packages/contracts/test/replica-unit.test.ts` | added test; expectations | rendered text and refusal message (approved, decisions.md) |
| `apps/agent/test/postgres.test.ts` | expectation | rendered line (approved) |
| `packaging/agent/install.sh` | modified | Podman 4.4; range size check |

## Local Verification

- The new contract test failed before the fix; the gate passes after.
- e2e: replica on scalia-w3 (Podman 4.9) and scalia-w2 (Podman 5.7), 143/143 requests OK through the edge.

## Deviations from Assessment

The range check was added after w2 (range 100000:65536 from an earlier setup) refused the second replica: "not enough unused
IDs in user namespace".
