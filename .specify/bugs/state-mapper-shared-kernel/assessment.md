# Bug Assessment: two VMs on one kernel cannot both open their state volume

- **Slug**: state-mapper-shared-kernel
- **Created**: 2026-11-29
- **Source**: pasted text (OrbStack multi-machine validation)
- **Verdict**: valid
- **Severity**: medium

## Report (verbatim or summarized)

With three OrbStack machines (one shared kernel), the first agent provisioned and opened its LUKS state volume; the others
failed `cryptsetup open` with "Device scalia-state already exists" and never registered.

## Symptom

The state volume's device-mapper name is the fixed `scalia-state` (agent luks.ts, seal.ts, state-disk.ts and the boot unit
scalia-state-luks.service). The device-mapper namespace is the kernel's, so VMs sharing a kernel (LXD system containers,
OrbStack machines) collide. Expected: each VM's volume has its own name.

## Reproduction

1. Two machines on one kernel, each provisioning the vault with no TPM (LUKS + passphrase).
2. The second `cryptsetup open ... scalia-state` fails: the name exists.

## Suspected Code Paths

- `apps/agent/src/exec/luks.ts` STATE_MAPPER; `seal.ts` (mount source check); `state-disk.ts` (wipe close);
  `images/bootc/app/config/systemd/scalia-state-luks.service`.

## Root Cause Hypothesis

A host-global name used as if per-VM. Confidence: high (reproduced; `dmsetup ls` showed one scalia-state for three machines).

## Proposed Remediation

**Preferred**: name the mapper `scalia-state-<machine id>`: the agent reads /etc/machine-id, the unit uses systemd's `%m`. A
host with no readable machine id keeps the plain name, so existing hosts and tests are unchanged.

**Files likely to change**: the four files above; `apps/agent/test/seal-luks.test.ts`, `seal-unit.test.ts`.

**Tests to add or update**: provisioning opens, formats and closes the machine-id name; the unit test expands %m as systemd does.

## Risks & Considerations

- A VM provisioned before the change has its volume opened under the old name by an older unit; the new unit opens it under the
  new name (cryptsetup open takes any name), so an upgrade with both agent and unit replaced keeps working. Mixing an old unit
  with a new agent would refuse the mount check until the unit is updated: both ship in the same image.
- Cloned VMs must have distinct machine ids (systemd regenerates an empty /etc/machine-id at first boot).

## Open Questions

- None.
