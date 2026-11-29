# Bug Assessment: a registered VM never becomes ready

- **Slug**: registering-never-ready
- **Created**: 2026-11-29
- **Source**: pasted text (OrbStack multi-machine validation)
- **Verdict**: valid
- **Severity**: high

## Report (verbatim or summarized)

Three agents registered and their boot reports were accepted ("the panel reports this VM as registering"), and `scalia vm list`
kept all three in registering.

## Symptom

deriveVmState moves only ready -> drift and drift -> ready. Nothing moves registering -> ready, and isolatesFromScheduling keeps
a registering VM out of placement, so a fresh install can never place a replica. Expected: the VM's first boot report finishes its
registration.

## Reproduction

1. Register a VM; let agent-net send its boot report.
2. vm.get answers registering forever.

## Suspected Code Paths

- `apps/api/src/vms/state.ts` deriveVmState.

## Root Cause Hypothesis

The registering -> ready transition (allowed by the domain machine) was never wired. Confidence: high.

## Proposed Remediation

**Preferred**: in deriveVmState, a registering VM moves to ready on a match or an unknown result; a drift result keeps it
registering (the machine has no registering -> drift).

**Files likely to change**: `apps/api/src/vms/state.ts`, `apps/api/test/vms-state.test.ts`.

**Tests to add or update**: match and unknown make a registering VM ready; drift keeps it registering.

## Risks & Considerations

- A VM whose first report differs from its expected digest stays registering; an operator sees it in the VM list.

## Open Questions

- None.
