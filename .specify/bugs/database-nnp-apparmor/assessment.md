# Bug Assessment: managed Postgres never starts on an AppArmor host (NoNewPrivileges)

- **Slug**: database-nnp-apparmor
- **Created**: 2026-11-30
- **Source**: found while running the T089 PITR on the Magalu test VM (Ubuntu 24.04, Podman 4.9.3, AppArmor on)
- **Verdict**: valid
- **Severity**: high (no managed database can start on Ubuntu hosts with AppArmor, the most common host)

## Symptom
`db create` stays in `creating` and then fails. The container's PID 1 is `gosu postgres docker-entrypoint.sh …` spinning at
100% CPU; Postgres never accepts connections. The kernel logs `apparmor="DENIED" operation="signal" … profile=
"containers-default-0.57.4-apparmor1" … peer="containers-default-0.57.4-apparmor1//&crun"`.

## Reproduction (on the test VM, same image, `podman run` with one option of the unit at a time)
| Options | Result |
|---|---|
| none | ready |
| the unit's capabilities (`--cap-drop=ALL` + CHOWN, DAC_OVERRIDE, FOWNER, SETUID, SETGID) | ready |
| idmap volume | ready |
| `--security-opt=no-new-privileges` | not ready |
| capabilities + `no-new-privileges` | not ready |
| `--user postgres` (no gosu) + capabilities + `no-new-privileges` + idmap volume | not ready: backends hang in `authentication`, same denials (`signal=pwr`) |

## Suspected Code Paths
- `apps/agent/src/exec/postgres.ts:88` `NoNewPrivileges=true` in `renderPostgresUnit`.

## Root Cause Hypothesis
With no_new_privs set, the container process cannot move to crun's own AppArmor profile, so it runs under the stacked label
`containers-default//&crun`. The containers-default profile only allows signals to its own label, so every signal between
Postgres processes (gosu's setxid broadcast, the postmaster's latch and shutdown signals) is denied, and Postgres hangs.
Hosts without AppArmor (the OrbStack machines) never showed it. Replicas are not affected: they run under gVisor (runsc).
Confidence: high (bisected on the host, denials logged).

## Proposed Remediation
**Preferred**: drop `NoNewPrivileges=true` from the database unit only. The container still starts as root with only the five
capabilities above, in its own user namespace (`UserNS=auto`), under the containers-default AppArmor profile, and gosu drops
to `postgres`: no_new_privs adds little over that (it would only stop a setuid binary in the image from regaining the same
five capabilities inside the namespace).

**Alternatives**:
- Keep `NoNewPrivileges` and run with `apparmor=unconfined`: loses AppArmor confinement entirely; worse.
- Run the database under gVisor like the replicas: ADR-014 chose crun for databases (I/O, pgBackRest).
- Ship our own AppArmor profile that allows signals to the stacked peer: host-specific, against spec os-agnostic-hosts.

**Files likely to change**: `apps/agent/src/exec/postgres.ts`, `apps/agent/test/postgres.test.ts`.

**Tests to add or update**: the unit test that lists the hardening flags asserts `NoNewPrivileges=true`; it changes to assert
its absence, with this bug named. This changes an approved expectation, so it needs the developer's approval.

## Risks & Considerations
- A database unit already written on a host keeps the flag until the agent writes it again (next `db.create`/restore/switch).
