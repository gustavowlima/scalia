# Bug Assessment: PITR restore containers hang under AppArmor (no-new-privileges)

- **Slug**: restore-nnp-apparmor
- **Created**: 2026-11-30
- **Source**: pasted text (the T068 VM test run on the Magalu test VM, and a direct reproduction on the same VM)
- **Verdict**: valid
- **Severity**: high

## Report (verbatim or summarized)

`apps/agent/test/vm-database-restore.test.ts` (T068) run on `scalia-test-vm-neb` (Ubuntu 24.04, AppArmor enabled, Podman 4.9.3, crun) against the
Magalu Object Storage bucket `scalia-gate-pitr-11301008`. `db.create`, two batches of rows and `db.backupCheck` pass. `pitr.restore` then fails
("pitr.restore refused: pgBackRest restore failed:", empty cause) and the test times out at 600 s.

Direct reproduction on the same VM with the image the test uses (`scalia-postgres`, by digest):

```
podman run --rm --runtime=crun --userns=auto --cap-drop=ALL \
  --cap-add=CHOWN --cap-add=DAC_OVERRIDE --cap-add=FOWNER --cap-add=SETUID --cap-add=SETGID \
  --security-opt=no-new-privileges <image> gosu postgres id      -> prints nothing, hangs until `timeout 25`
the same command without --security-opt=no-new-privileges        -> uid=999(postgres) gid=999(postgres) groups=999(postgres),101(ssl-cert)
```

## Symptom

A point-in-time restore never completes on an AppArmor host: the container that runs `gosu postgres pgbackrest ... restore` never returns, so
`pitr.restore` fails (or is killed by the caller's timeout) with an empty cause. Expected: the restore runs to the end and the copy starts.

## Reproduction

1. A VM with AppArmor enabled (Ubuntu 24.04), Podman 4.9.3 with crun, the Scalia Postgres image pulled by digest.
2. Run the `podman run` command above with `--security-opt=no-new-privileges`: `gosu postgres id` never returns.
3. Run it without that flag: it returns at once.
4. Run `vm-database-restore.test.ts` with `SCALIA_VM_TESTS=1`: `pitr.restore` fails and the test times out.

## Suspected Code Paths

- `apps/agent/src/exec/database-restore.ts:66-79` (`containerFlags`) — passes `--security-opt=no-new-privileges` to every restore container. Its
  comment says these are "the trusted runtime and hardening of the database unit", which the fix of `database-nnp-apparmor` (935237d) made false:
  the unit no longer sets `NoNewPrivileges`, the restore containers still do.
- `apps/agent/src/exec/database-restore.ts:104` — `pitr.restore`, two `podman run` calls with `...flags`: the volume preparation (`install -d`, no `gosu`)
  and `gosu postgres pgbackrest restore` (the call that hangs).
- `apps/agent/src/exec/database-restore.ts:162` — `pitr.start` starts the restored copy with the same flags; the image's entrypoint drops to postgres
  with `gosu`, so it hangs the same way.
- `apps/agent/src/exec/postgres.ts:4,89` — the already fixed sibling (database unit), where the cause and the reasoning are recorded.

## Root Cause Hypothesis

Same cause as `database-nnp-apparmor`. With `no_new_privs` set, the container runs under the stacked AppArmor label `containers-default//&crun`,
whose profile denies the signals between the processes of the container, so `gosu` (which switches to the `postgres` user and execs the command)
never completes. The fix of 935237d removed the flag from the database Quadlet unit only; `containerFlags` is a second place that sets it, and it
was not found because no unit test lists it. Confidence: high. The hang was reproduced in isolation (with and without the flag, same image and
other flags), so the flag is the variable.

## Proposed Remediation

**Preferred**: remove `--security-opt=no-new-privileges` from `containerFlags`, and correct its comment (the restore containers keep the
database unit's hardening: crun, `--userns=auto`, all capabilities dropped but the five Postgres needs). One line removed in one place covers all
three containers. This is the decision already taken for the unit (`database-nnp-apparmor`, decisions.md): remove `NoNewPrivileges`, keep the rest;
AppArmor unconfined stays rejected.

**Alternatives**:
- Keep the flag and add `--security-opt=apparmor=unconfined` to the restore containers: rejected before for the unit (it removes a whole layer).
- Build the restore container flags from the same list the unit uses (one source of truth for the hardening): better long term, since the two
  drifted once, but a larger change than the bug needs; record it in `docs/debt.md` if the developer wants it.

**Files likely to change**:
- `apps/agent/src/exec/database-restore.ts`
- `apps/agent/test/database-restore.test.ts`

**Tests to add or update**:
- A failing test first: no `podman run` of `pitr.restore` or `pitr.start` carries `--security-opt=no-new-privileges`, and each still carries
  `--runtime=crun`, `--userns=auto` and `--cap-drop=ALL`. It fails today and passes after the fix.
- The VM test `vm-database-restore.test.ts` on the AppArmor VM is the proof the unit test cannot give: it must reach `pitr.switch` and the discard.

## Risks & Considerations

- Security: dropping `no_new_privs` from a restore container allows a setuid binary inside it to raise privileges. The container still has all
  capabilities dropped but five, runs in its own user namespace under crun, and runs only the Scalia Postgres image by digest. The same trade
  was accepted for the unit.
- The unit test cannot see the hang. Only a VM with AppArmor does; the gate must record that run.
- A restore that hangs leaves the copy's volume and a container behind until the caller's timeout; the cleanup of a stuck restore is out of scope here.
- A second AppArmor-sensitive spot may exist outside `apps/agent/src` (images, packaging). The grep for `no-new-privileges` and `NoNewPrivileges` finds
  none other in the agent code; the replica contract in `packages/contracts` keeps the flag on purpose (gVisor, not crun).

## Open Questions

- [NEEDS CLARIFICATION: should the restore containers' hardening come from one shared list with the unit, to stop this class of drift, or is the
  one-line removal enough for now?]
