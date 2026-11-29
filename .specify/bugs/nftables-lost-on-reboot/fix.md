# Bug Fix: the VM firewall is gone after a reboot without the panel

- **Slug**: nftables-lost-on-reboot
- **Fixed**: 2026-11-29
- **Assessment**: ./assessment.md
- **Status**: applied

## Changes

| File | Change | Notes |
|---|---|---|
| `apps/agent/src/exec/nftables.ts` | modified | `RULESET_FILE` is `/var/lib/scalia-exec/nftables.nft` (agent-exec's state directory, root 0700, on disk) |
| `images/bootc/app/config/systemd/scalia-nftables.service` | modified | condition and `ExecStart` load the same persistent file, before `network-pre.target` |
| `docs/operations/processes.md` | modified | the unit table names the new path |
| `apps/agent/test/nftables.test.ts` | modified, added test | the plan path expectation moves off `/run` (it encoded the bug); a new test reads the unit and requires it to load the file the plan writes |

## Local Verification

- The two tests failed before the change and pass after; `bun test test/nftables.test.ts`: 6 pass, 0 fail.
- Test VM: after the panel resent the ruleset, `/var/lib/scalia-exec/nftables.nft` exists (734 bytes) and `scalia-nftables.service` is enabled. The reboot check is in the phase gate report.
