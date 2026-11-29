# Bug Fix: a VM rebooted with the panel off leaves the mesh

- **Slug**: mesh-lost-on-reboot
- **Fixed**: 2026-11-29
- **Assessment**: ./assessment.md
- **Status**: applied

## Summary

wireguard.apply seals the panel's mesh config; agent-exec re-applies it when it starts. The dead boot unit is removed.

## Changes

| File | Change | Notes |
|------|--------|-------|
| `apps/agent/src/exec/wireguard.ts` | modified | `WG_CONFIG_NAME`; the plan seals the config after the key is checked |
| `apps/agent/src/exec/agent-exec.ts` | modified | `reapplyMesh` |
| `apps/agent/src/exec-main.ts` | modified | runs `reapplyMesh` before serving the socket |
| `images/bootc/app/config/systemd/scalia-wireguard.service` | removed | its condition file never exists at boot |
| `images/bootc/app/Containerfile` | modified | no longer enables it |
| `docs/operations/processes.md` | modified | units table |
| `apps/agent/test/wireguard.test.ts` | added test | seal, re-apply at start, nothing for a VM without a config |

## Local Verification

- The new test failed before the fix (nothing re-applied: `reapplyMesh` did not exist). `bun test` in apps/agent → 389 pass.
- OrbStack: new agent installed, the panel sends wireguard.apply once (seals the config), panel off, both workers rebooted:
  wg0 is back on each and the edge serves.

## Deviations from Assessment

None.
