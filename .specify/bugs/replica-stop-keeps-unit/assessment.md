# Bug Assessment: a stopped replica starts again at the next reboot

- **Slug**: replica-stop-keeps-unit
- **Created**: 2026-11-29
- **Source**: pasted text (OrbStack multi-machine validation)
- **Verdict**: valid
- **Severity**: critical

## Report (verbatim or summarized)

After a dozen deploys, rollbacks and a drain, each OrbStack worker held 9 replica Quadlet files in /etc/containers/systemd;
7 of them belong to stopped replicas (failed or superseded releases). Each has `[Install] WantedBy=multi-user.target`. The
stopped release-7 unit on w1 has `IP=10.96.0.2`, the address the live replica of release 11 on w1 now holds.

## Symptom

`replica.stop` (apps/agent/src/exec/agent-exec.ts planFor) plans only `systemctl stop <replica>.service`. The Quadlet file
stays, so the next boot generates and starts every stopped replica: old code runs, and its address collides with a live
replica's (addresses are reused). Expected: a stopped replica does not come back; only the panel starts it again (a
rollback to its release re-sends quadlet.apply).

## Reproduction

1. Deploy twice (or deploy and roll back): the earlier release's replicas are stopped.
2. `ls /etc/containers/systemd`: their .container files are still there, WantedBy=multi-user.target.
3. Reboot the VM: they start again.

## Suspected Code Paths

- `apps/agent/src/exec/agent-exec.ts` planFor "replica.stop".

## Root Cause Hypothesis

The stop was modeled as a service stop, not as the replica leaving the VM. Confidence: high.

## Proposed Remediation

**Preferred**: the replica.stop plan removes `<QUADLET_DIR>/<replica>.container` after the unit stops (the plan's `removes`,
with force, so a file already gone is fine).

**Files likely to change**: `apps/agent/src/exec/agent-exec.ts`, `apps/agent/test/replica-ops.test.ts`.

**Tests to add**: replica.stop removes the Quadlet file.

## Risks & Considerations

- A rollback reuses the release's replica ids: createReplica sends quadlet.apply again, so the file comes back.
- The generated unit stays loaded until the next daemon-reload; nothing starts it, and a boot no longer generates it.
- Existing VMs keep their stale files until the replicas are stopped again; on the OrbStack cluster they are removed by hand.
