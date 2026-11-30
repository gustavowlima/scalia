# Feature Specification: the organization's signing key on each VM

**Feature Branch**: `feat/foundation-mvp`
**Created**: 2026-11-30
**Status**: Approved (developer's standing instruction, 2026-11-29: "finalize" / "faça você mesmo")
**Input**: found while closing T089. agent-exec starts only images signed by a key in `/etc/scalia/trust`
(`apps/agent/src/exec/replica-ops.ts`, T037), and nothing put the organization's key there: on the OrbStack VMs and on the
test VM it was copied by hand. A freshly installed VM refused every deploy with "the organization has no trusted signing key".

## Decisions

- The key reaches the VM from the operator, at install time, through `install.sh --signing-key <cosign.pub>`. The panel never
  sends keys: a panel that is taken over must not be able to make a VM trust an image it signed itself.
- Each key is one file named by its digest, so adding a key (rotation) never replaces the one in use. Removing a key is a
  manual step on the VM.

## Requirements

- **FR-001**: When `install.sh` runs on a host with no key in `/etc/scalia/trust`, it MUST refuse without `--signing-key`,
  naming the flag and why, and change nothing.
- **FR-002**: When `--signing-key` names a file that is not a PEM public key, `install.sh` MUST refuse.
- **FR-003**: When `--signing-key` is given, `install.sh` MUST add the key to `/etc/scalia/trust` without removing the others.
- **FR-004**: An upgrade without `--signing-key` on a host that already has a key MUST keep the keys.

## Success Criteria

- **SC-001**: On a fresh install with `--signing-key`, a deploy of an image signed with that key reaches `done` (T089, test VM,
  2026-11-30).

## Out of Scope

- Keys kept in the panel per organization and shown in the web; key revocation from the panel.
