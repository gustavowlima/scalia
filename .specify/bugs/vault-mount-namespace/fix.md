# Bug Fix: vault refused under systemd, mount listed twice

- **Slug**: vault-mount-namespace
- **Fixed**: 2026-11-29
- **Assessment**: ./assessment.md
- **Status**: applied

## Changes

| File | Change | Notes |
|---|---|---|
| `apps/agent/src/exec/seal.ts` | modified | `requireVolume` accepts the `findmnt` output when it has at least one line and every line is `/dev/mapper/scalia-state` |
| `apps/agent/test/seal-luks.test.ts` | added tests | the volume listed twice is accepted; the volume with `tmpfs` stacked on it is refused |

## Local Verification

- The new "listed twice" test failed before the change and passes after; the stacked `tmpfs` test passes before and after.
- `bun test test/seal-luks.test.ts test/seal.test.ts test/seal-unit.test.ts`: 46 pass, 0 fail.
- Test VM: `scalia-agent-exec.service` (with `PrivateTmp` and `ProtectHome`) opens the vault; the panel link starts.
