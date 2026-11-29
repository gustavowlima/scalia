# Bug Assessment: the VM firewall is gone after a reboot without the panel

- **Slug**: nftables-lost-on-reboot
- **Created**: 2026-11-29
- **Source**: phase gate run (T089) on the test VM: reboot with the panel off
- **Verdict**: valid
- **Severity**: critical

## Symptom

Before the reboot, `table inet scalia` held the panel's ruleset (pair sets, antispoofing, private-range drops). After `systemctl reboot` with the panel off, `nft list table inet scalia` fails: the table does not exist. The replicas run with no isolation until the panel sends `nftables.apply` again.

## Reproduction

1. The panel applies a ruleset (`nftables.apply`): agent-exec writes `/run/scalia/nftables.nft` and runs `nft -f` on it.
2. Reboot the VM with the panel off.
3. `/run` is a tmpfs, so the file is gone; `scalia-nftables.service` has `ConditionPathExists=/run/scalia/nftables.nft`, so it is skipped; no table is loaded.

## Suspected Code Paths

- `apps/agent/src/exec/nftables.ts`: `RULESET_FILE = "/run/scalia/nftables.nft"`.
- `images/bootc/app/config/systemd/scalia-nftables.service`: condition and `ExecStart` on the same `/run` path.

## Root Cause Hypothesis

Confidence: high. The ruleset is written to volatile storage, and the unit meant to restore it at boot reads the same volatile path.

## Proposed Remediation

Write the ruleset to `/var/lib/scalia-exec/nftables.nft` (agent-exec's state directory, root-only, on disk) and point the boot unit's condition and `ExecStart` at it. The unit already runs before `network-pre.target`.

**Tests**: the plan writes to the persistent path; the boot unit names the same path as the plan, so the two cannot drift.
