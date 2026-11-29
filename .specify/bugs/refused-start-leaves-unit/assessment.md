# Bug Assessment: a replica refused before it loaded keeps its Quadlet file, and a reboot starts it

- **Slug**: refused-start-leaves-unit
- **Created**: 2026-11-29
- **Source**: found while validating `packaging/agent/install.sh` on a fresh OrbStack machine (scalia-w3)
- **Verdict**: valid
- **Severity**: high (security: the unit of an image whose signature check failed stays enabled for the next boot)

## Report

On w3 (cosign missing), `replica.start` was refused at the signature check. The rollback sent `replica.stop`, which was refused
(`replica ... does not run on this VM`), and `/etc/containers/systemd/<replica>.container` stayed. The file is
`WantedBy=multi-user.target`: the next boot generates and starts the unit, without the checks `replica.start` makes.

## Symptom

`replica.stop` refuses a replica that is not running, even when its Quadlet file is installed. Expected: the stop removes the
file; it refuses only when there is neither a running unit nor a file.

## Suspected Code Paths

- `apps/agent/src/exec/agent-exec.ts` (`replica.stop` plan): `checkReplicaStop` first, then stop and remove.
- `apps/agent/src/exec/replica-ops.ts:checkReplicaStop` — refuses on `!runningHere`. A start refused before `daemon-reload`
  never loaded the unit, so it is never "running".

## Root Cause Hypothesis

The stop treats "not running" as "nothing to do", but `quadlet.apply` already installed the file. Confidence: high.

## Proposed Remediation

**Preferred**: in the `replica.stop` plan, a replica that does not run but has its Quadlet file gets a plan that only removes
the file (no `systemctl stop` of a unit systemd never loaded). Neither running nor installed: refused as today.

**Files likely to change**: `apps/agent/src/exec/agent-exec.ts`, `apps/agent/src/exec/replica-ops.ts`,
`apps/agent/test/replica-ops.test.ts`.

**Tests to add**: an installed, not running replica: `replica.stop` succeeds, removes the file, runs no stop.
