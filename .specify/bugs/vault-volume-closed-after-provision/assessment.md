# Bug Assessment: the state volume stays closed after the first provisioning, so a fresh host never seals

- **Slug**: vault-volume-closed-after-provision
- **Created**: 2026-11-29
- **Source**: found while validating `packaging/agent/install.sh` on a fresh OrbStack machine (scalia-w3)
- **Verdict**: valid
- **Severity**: high

## Report

On a fresh host, agent-net provisions the vault (`vault provisioned with option file`, no TPM: a LUKS volume keyed by a
passphrase file), then every seal is refused: `the LUKS state volume is not open and mounted at /var/lib/scalia-exec/sealed ...
Fix: start the unit that opens it (systemctl start scalia-state-luks.service)`. Registration never completes until an operator
starts the unit or reboots. On w1 and w2 the unit was started by hand during the e2e, which hid it.

## Symptom

`provisionStateVolume` leaves the volume closed ("the boot unit opens it"), but the boot unit already ran (skipped by
`ConditionPathExists`, the volume did not exist at boot). Expected: the first provisioning leaves the volume open and mounted.

## Suspected Code Paths

- `apps/agent/src/exec/luks.ts:provisionStateVolume` — returns after `recordVault`, volume closed.
- `packaging/agent/systemd/scalia-state-luks.service` — the only opener; runs at boot, skipped when the volume is absent.

## Root Cause Hypothesis

First boot ordering: the opener runs before the volume exists and nothing runs it after provisioning. Confidence: high.

## Proposed Remediation

**Preferred**: after the record is written, `provisionStateVolume` starts `scalia-state-luks.service` (the one opener, so the key
handling and the mount stay in one place). A failed start is a refusal with cause and fix; the record stays (the volume is good,
and the unit can be started again).

**Files likely to change**: `apps/agent/src/exec/luks.ts`, `apps/agent/test/seal-luks.test.ts`

**Tests to add**: a fresh provisioning starts the opener after the record is written.

## Risks & Considerations

- Answering an existing record still runs no command (existing test), so a host that had the volume closed by a failed start
  needs the unit started by the operator, as the refusal says.
