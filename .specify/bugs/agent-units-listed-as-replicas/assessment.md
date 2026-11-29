# Bug Assessment: the agent's own Quadlet services are listed as replicas

- **Slug**: agent-units-listed-as-replicas
- **Created**: 2026-11-29
- **Source**: found while validating `packaging/agent/install.sh` on a fresh OrbStack machine (scalia-w3)
- **Verdict**: valid
- **Severity**: high

## Report

w3 has no replicas, yet agent-net pushed a metrics round every 5 s and logged `metrics push failed`. Since the hybrid packaging
(spec os-agnostic-hosts), `scalia-agent-net.container` (and `scalia-caddy.container` on an edge) live in
`/etc/containers/systemd`, and `replicas.list` returns them: they are Quadlet units with one `Image=` line.

## Symptom

`listReplicas` returns every active Quadlet unit with an image. Expected: only replica units (rendered by `renderReplicaUnit`,
whose description starts with `REPLICA_DESCRIPTION`). On an OS-agnostic host the operator's own Quadlet units are not replicas
either.

## Suspected Code Paths

- `apps/agent/src/exec/replicas.ts:listReplicas` — filters by suffix, database prefix, unit name and image only.
- `packages/contracts/src/replica-unit.ts` — `Description=${REPLICA_DESCRIPTION}${name}` is the replica marker.

## Root Cause Hypothesis

The listing predates other Quadlet units on the host; the marker exists but is not checked. Confidence: high.

## Proposed Remediation

**Preferred**: `listReplicas` keeps only units whose `Description=` line starts with `REPLICA_DESCRIPTION`.

**Files likely to change**: `apps/agent/src/exec/replicas.ts`, `apps/agent/test/executor.test.ts` (its unit fixture gets the
real replica description; the expected results stay).

**Tests to add**: the agent's own units and an operator's unit beside a replica: only the replica is listed.

## Risks & Considerations

- A replica unit rendered before the marker existed would drop out of the list. The marker is written by every renderer
  version in this repository (`renderReplicaUnit`), so no such unit exists.
