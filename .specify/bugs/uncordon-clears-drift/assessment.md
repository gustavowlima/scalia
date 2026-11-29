# Bug Assessment: vm.uncordon clears drift and unreachable

- **Slug**: uncordon-clears-drift
- **Created**: 2026-11-29
- **Source**: audit of task T073
- **Verdict**: valid
- **Severity**: medium

## Symptom

`vm.uncordon` (`apps/api/src/rpc/handlers.ts`) checked only `canTransition(VmState, state, "ready")`. The machine allows drift → ready and unreachable → ready (they clear when the VM reports again), so an uncordon moved a VM in drift (OS image differs from the expected one) back to ready, hiding the drift. Its own refusal says "only a cordoned VM can be uncordoned".

## Root Cause

Confidence: high. The procedure asked the machine whether ready is reachable instead of whether it undoes a cordon.

## Proposed Remediation

Accept `cordoned` only; keep the machine check. Regression test: a cordoned VM goes to ready; drift and unreachable are refused and keep their state.
