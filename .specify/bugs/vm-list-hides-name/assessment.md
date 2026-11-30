# Bug Assessment: `scalia vm list` hides the name the other vm commands take

- **Slug**: vm-list-hides-name
- **Created**: 2026-11-30
- **Source**: found while closing T089
- **Verdict**: valid
- **Severity**: medium

## Symptom
`vm get`, `vm cordon`, `vm drain`, `vm maintenance` and `vm token --vm` select a VM by its panel name (`vm-<id8>`), but
`vm list` printed only the id, status and OS, so the user had no way to learn the name; passing the id failed with "no vm named".

## Suspected Code Paths
- `apps/cli/src/client.ts` `Vm` has no `name`; `apps/cli/src/rpc-client.ts` `toVm` drops it; `apps/cli/src/commands/vm.ts` `vmLine`.

## Root Cause Hypothesis
The CLI's view of a VM was cut down from the contract's `Vm`, and `name` was left out. Confidence: high.

## Proposed Remediation
Carry `name` through `toVm` and print it first in `vmLine`.

**Tests to add**: `apps/cli/test/vm-commands.test.ts` (vm list gives each VM's name).
