# Feature Specification: deleting a managed database removes it from its VM

**Feature Branch**: `feat/foundation-mvp`
**Created**: 2026-11-29
**Status**: Approved (developer's standing instruction to proceed with the recommended options, 2026-11-29)
**Input**: `database.delete` removed only the panel's row. On OrbStack the instance kept running on its VM with its unit
installed, its address went back to the pool, and the next database got the same address and failed to start
(docs/debt.md, 2026-11-29).

## Decisions

- The instance, its data volume, its unit, its pgBackRest config and its secrets leave the VM.
- The backups in the organization's storage are kept: they expire by the database's retention. A database deleted by mistake can
  still be restored to a point in time until then. No extra backup is taken at delete: WAL archiving is continuous, and a clean
  stop archives the last segment.

## User Scenarios & Testing

### User Story 1 - Delete frees the VM and the address (Priority: P1)

An operator deletes a database. Its instance stops and its data leaves the VM; the database shows "deleting" until the VM
confirms, then disappears; its address can go to a new database.

**Acceptance Scenarios**:

1. **Given** a placed database, **When** an owner or admin deletes it, **Then** it is recorded "deleting", and the panel sends its
   VM `db.delete`.
2. **Given** the VM answers ok, **Then** the row, its consumer links are removed, and the VM's firewall no longer names the address.
3. **Given** the VM refuses or is unreachable, **Then** the database stays "deleting" with the cause logged, and the panel tries
   again on the next round.
4. **Given** a database never placed on a VM (failed before placement), **When** it is deleted, **Then** its row is removed with no
   send.

### Edge Cases

- `db.delete` is idempotent: a second send after a partial run finishes the removal; a VM that has nothing of the instance
  answers ok.
- After `db.delete`, a reboot of the VM does not bring the instance or its secrets back.

## Requirements

- **FR-001**: When `database.delete` is called, the system MUST record the database as "deleting", with the same authorization
  and audit as before.
- **FR-002**: The agent MUST offer `db.delete` (instance id and the literal confirmation `delete-database`): stop the unit,
  remove its Quadlet file, its data volume, its pgBackRest directory, its secret directory and its entry in the sealed secrets
  index.
- **FR-003**: The panel MUST send `db.delete` for every "deleting" database placed on a VM; on ok it MUST remove the consumer
  links and the row, then apply that VM's firewall again.
- **FR-004**: A refused or failed `db.delete` MUST leave the database "deleting" and be retried on the next round.
- **FR-005**: The backups in the storage MUST NOT be deleted by `db.delete`.

## Success Criteria

- **SC-001**: On a real VM, after delete, `podman ps`, the Quadlet directory and `podman volume ls` show nothing of the
  instance, and a new database can take the freed address.

## Out of Scope

- Deleting the backups from the storage ahead of their retention.
- A delete of the database's VM state when the VM is gone (the row stays "deleting"; decommission clears the VM).
