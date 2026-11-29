# Bug Assessment: db.create fails at readiness: agent-exec cannot exec into new containers

- **Slug**: exec-mount-namespace
- **Created**: 2026-11-29
- **Source**: pasted text (OrbStack multi-machine validation, database scenario)
- **Verdict**: valid
- **Severity**: critical

## Report (verbatim or summarized)

`scalia db create` on the OrbStack cluster ended failed after two minutes: "waiting for scalia-db-… to accept connections
failed: Error: unable to find user root: no matching entries in passwd file". The instance was running and its log said
"database system is ready to accept connections".

## Symptom

agent-exec runs `podman exec <unit> pg_isready …` (apps/agent/src/exec/database.ts) and pgBackRest the same way. Run by
hand on the VM, the command succeeds; run from agent-exec's mount namespace (`nsenter -t <agent-exec pid> -m`), it fails
with that error. Expected: agent-exec can exec into any container on its VM.

## Reproduction

1. A VM whose agent-exec started before the database container (any VM: the instance is created later).
2. db.create: the readiness step fails with "unable to find user root".
3. `nsenter -t $(systemctl show -p MainPID --value scalia-agent-exec) -m podman exec <unit> true` → same error.

## Suspected Code Paths

- `images/bootc/app/config/systemd/scalia-agent-exec.service` — `PrivateTmp=yes`, `ProtectHome=yes`.

## Root Cause Hypothesis

Both options give the service its own mount namespace, made when it starts. containers/storage keeps its graph root a
private mount, so the rootfs of a container started later never reaches that namespace; podman exec cannot read the
container's /etc/passwd. A fresh transient unit with either option works, because its namespace is made after the container.
Confidence: high (each option alone works in a new unit; agent-exec's namespace fails).

## Proposed Remediation

**Preferred**: remove both options; state in the unit why no mount-namespace option may be added; a test reads the unit and
refuses any option that creates a mount namespace.

**Alternatives**: run every podman exec through `systemd-run --wait --pipe` (a new namespace per call). More moving parts.

**Files likely to change**: the unit, a new `apps/agent/test/exec-unit.test.ts`.

## Risks & Considerations

- agent-exec loses a private /tmp and the /home masking. It is root and runs only the closed operation list; its staged
  files live under /run/scalia, not /tmp.
- pgBackRest steps (stanza, backups, restores) use the same exec path: they were broken the same way on any VM.
