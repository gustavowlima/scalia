# Bug Assessment: a failed vault provisioning leaves the volume, and the VM can never register

- **Slug**: vault-failed-provision-leftover
- **Created**: 2026-11-29
- **Source**: found while validating `packaging/agent/install.sh` on a fresh OrbStack machine (scalia-w3, Ubuntu 24.04)
- **Verdict**: valid
- **Severity**: high

## Report

On scalia-w3, `install.sh --vault file` started the agent. The first `vault.provision` formatted and opened the volume, then
`mkfs.ext4` failed (`/dev/mapper/scalia-state-<id> does not exist`: udev on that machine did not make the node). Every retry
then refused: `state.luks already exists, so the volume is provisioned`, and registration refused with `state.luks exists but
vault.json does not, so the vault backend is unknown`. The agent never recovers; an operator has to delete files by hand.

## Symptom

A provisioning that fails after `truncate` leaves `state.luks` (and its key file) with no record. Expected: a failed
provisioning leaves nothing, so the next retry starts clean once the cause is fixed.

## Reproduction

1. Host where a step after `truncate` fails (mkfs, cryptsetup open, luksFormat).
2. Agent retries `vault.provision`.
3. Every retry is refused with `volume-exists`; registration is refused forever.

## Suspected Code Paths

- `apps/agent/src/exec/luks.ts:provisionStateVolume` — `formatWith` creates `STATE_VOLUME_FILE` and the key file; on failure
  only the loop device is detached (`detach`), the files stay.
- `apps/agent/src/exec/luks.ts:requireNoVolume` — refuses on any existing volume file, by design (never overwrite a sealed copy).

## Root Cause Hypothesis

`provisionStateVolume` cleans the loop device on failure but not the files it made. The volume never held a sealed copy (the
record is written last), so removing it is safe; keeping it turns a transient failure into a permanent refusal. Confidence: high.

## Proposed Remediation

**Preferred**: in `provisionStateVolume`, when `formatWith` fails, remove `STATE_VOLUME_FILE` and the key file this run wrote
(`PASSPHRASE_FILE` or `TPM_KEY_FILE`), after `detach`. Only this run's files: the guard `requireNoVolume` still refuses a volume
that existed before the run.

**Files likely to change**: `apps/agent/src/exec/luks.ts`, `apps/agent/test/seal-luks.test.ts`

**Tests to add**: a provisioning whose `mkfs.ext4` fails removes the volume and key files after the detach; the refusal still
names the failing step.

## Risks & Considerations

- Must never remove a pre-existing volume: the removal only runs after this run's own `requireNoVolume` passed.
