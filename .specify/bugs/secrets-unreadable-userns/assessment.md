# Bug Assessment: a non-root replica cannot read its own secrets

- **Slug**: secrets-unreadable-userns
- **Created**: 2026-11-29
- **Source**: pasted text (OrbStack multi-machine validation, DATABASE_URL consumer)
- **Verdict**: valid
- **Severity**: critical

## Report (verbatim or summarized)

A consumer service (run user 999) linked to a database restarted in a loop: "sh: 0: cannot open /run/secrets/CHECK:
Permission denied". Its DATABASE_URL file was unreadable the same way, so no replica with a run user could use a secret.

## Symptom

The agent writes each secret file 0400, owned by the replica's UID on the host (apps/agent/src/exec/secrets.ts). The unit
runs the container with `UserNS=auto` and `User=<uid>`, so the UID inside maps to a shifted host UID, and the files are
foreign inside. Expected: the replica's user reads its secret files, and no other user does.

## Reproduction

1. A service with a run user and a secret; deploy it.
2. Inside, `cat /run/secrets/<NAME>` → Permission denied.

Checked on w1 with runsc: a 0400 file owned by host UID 999, mounted `ro` → denied; mounted `ro,idmap` → readable.

## Suspected Code Paths

- `packages/contracts/src/replica-unit.ts` renderReplicaUnit — `Volume=<dir>:/run/secrets:ro,Z`; SECRETS_MOUNT validator.

## Root Cause Hypothesis

The ownership was set for the host's UID space, and the mount did not translate it into the container's user namespace.
Confidence: high (reproduced both ways).

## Proposed Remediation

**Preferred**: mount the secrets `ro,Z,idmap`; the validator accepts the option. The files keep 0400 and the replica's UID.

**Alternatives**: world-readable files (any host user could read them); chown to the mapped host UID (unknown until the
container starts under UserNS=auto).

**Files likely to change**: `packages/contracts/src/replica-unit.ts`, `packages/contracts/test/replica-unit.test.ts`.

## Risks & Considerations

- The database units already mount their secrets with `U` under crun; this changes only the replica units.
