# Bug Assessment: sealed secrets are not restored at boot when no desired state is saved

- **Slug**: boot-secrets-no-state
- **Created**: 2026-11-29
- **Source**: found while installing the agent as systemd services on the test VM (T089 preparation)
- **Verdict**: valid
- **Severity**: high

## Symptom

After agent-exec restarts (a service restart or a reboot), agent-net logs "log read of <replica> failed: agent-exec has not restored its secrets since it started" every 30 s, forever. The boot recovery logs "boot: no saved state; the panel will send the desired state" and never calls `secrets.restore`.

## Reproduction

1. A VM that runs replicas from the panel's operations (the event log): the agent never writes a desired-state file, so `/var/lib/scalia/state` has no saved state.
2. Restart `scalia-agent-exec.service` and `scalia-agent-net.service` (or reboot the VM).
3. agent-net's boot recovery returns `no-saved-state` without the secrets step; agent-exec's restored flag stays false.

## Suspected Code Paths

- `apps/agent/src/reconcile/boot.ts` `bootRecovery`: returns `{ kind: "no-saved-state" }` before `applySecrets`.
- `apps/agent/test/boot.test.ts` "boot with no saved state reports it and does nothing": encodes this behavior.

## Root Cause Hypothesis

Confidence: high. Restoring the sealed secrets does not depend on the desired state (it reopens the sealed index and rewrites the mounts under `/run`), but the boot ties it to a saved state that the event-driven path never writes.

Impact: log reading is blocked after any agent-exec restart; after a reboot without the panel, replicas that use secrets start without their files (`/run` is a tmpfs), which breaks the phase gate (T089, "reboot sem painel").

## Proposed Remediation

Run the secrets step at boot whether or not a state is saved. With no saved state, report it with the secrets step and start or stop no replica. A VM with nothing sealed restores an empty index, so a new VM is not affected.

**Tests**: no saved state restores the sealed secrets and touches no replica; the old "does nothing" expectation changes to "restores secrets only" (it encoded the bug).
