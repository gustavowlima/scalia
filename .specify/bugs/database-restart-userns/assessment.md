# Bug Assessment: a managed database cannot start again after its uid range is taken

- **Slug**: database-restart-userns
- **Created**: 2026-11-29
- **Source**: pasted text (found on the scalia-spike VM while designing restore, T068)
- **Verdict**: valid
- **Severity**: critical

## Report (verbatim or summarized)

A database unit (UserNS=auto) was stopped, another container with --userns=auto started and took the first free uid range
(0:100000:1024), and the database's next start got another range (0:101024:1024). The entrypoint then failed: `find:
'/var/lib/postgresql/18/docker': Permission denied` and `chown ... Operation not permitted`. systemd gave up after its restart limit.

## Symptom

The data volume keeps the ownership of the uid range of the first start. Any later start under another range cannot read its
own data, so a reboot or a restart can leave a database down for good. Expected: the database starts on its data whatever range
it gets.

## Reproduction

1. Start a database unit rendered by renderPostgresUnit; create a table.
2. `systemctl stop` the unit; `podman run -d --userns=auto alpine sleep 600`.
3. `systemctl start` the unit: it fails with Permission denied on PGDATA.

## Suspected Code Paths

- `apps/agent/src/exec/postgres.ts` renderPostgresUnit: `Volume=<unit>:/var/lib/postgresql` with `UserNS=auto`.

## Root Cause Hypothesis

UserNS=auto picks the first free range at each start, and a plain named volume stores the host uids of the range that wrote it.
Confidence: high (reproduced, and the idmap variant starts under a new range).

## Proposed Remediation

**Preferred**: mount the data volume with `:idmap`. Files are stored as the container sees them (uid 999 on disk), so any range
opens them. Verified on podman 5.7 with an ext4 volume.

**Alternatives**:
- `:U`, which chowns the whole data directory at every start: correct, but slow on a large database.

**Files likely to change**: `apps/agent/src/exec/postgres.ts`, `apps/agent/test/postgres.test.ts`, `apps/agent/test/vm-database.test.ts`.

**Tests to add or update**: the unit carries `:idmap`; on the VM, stop, take the range, start, and the data is there.

## Risks & Considerations

- idmapped mounts need kernel 5.12+ and filesystem support (ext4, xfs, btrfs): the app VM image qualifies.
- Volumes created before the fix keep the old ownership; none exists outside test VMs.

## Open Questions

- None.
