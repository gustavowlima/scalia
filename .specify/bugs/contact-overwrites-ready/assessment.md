# Bug Assessment: the link's contact write puts a fresh VM back to registering

- **Slug**: contact-overwrites-ready
- **Created**: 2026-11-29
- **Source**: found while validating `packaging/agent/install.sh` on a fresh OrbStack machine (scalia-w3)
- **Verdict**: valid
- **Severity**: high

## Report

w3 registered; its agent logged `boot report accepted: the panel reports this VM as ready`, yet `scalia vm list` kept showing it
`registering` minutes later. A VM in `registering` gets no replicas.

## Symptom

The boot report writes `ready`, then the VM is `registering` again. Expected: `ready` stays.

## Reproduction

1. A VM registers; its link opens at the same moment it sends its first boot report.
2. `recordContact` reads the VM (`registering`), the boot report writes `ready`, `recordContact` writes the read copy back.
3. Every later contact tick reads and keeps `registering`; only the next boot report (an agent restart) repairs it.

## Suspected Code Paths

- `apps/api/src/agent/contact.ts:recordContact` — read, change `lastSeenAt`, write the whole record back. Its own `ponytail:`
  comment names this race and the fix (one UPDATE of `last_seen_at`).

## Root Cause Hypothesis

Lost update: the contact write carries a stale state. Confidence: high (the order matches the logs: link up and boot report
within the same second).

## Proposed Remediation

**Preferred**: a store method `vms.touch(vmId, at)` that writes only `lastSeenAt` (Postgres: one `UPDATE vm SET last_seen_at`),
and `recordContact` uses it. The Postgres `vms` block moves from `pg-store.ts` (over the size limit) to `pg-vm.ts`.

**Files likely to change**: `apps/api/src/agent/contact.ts`, `apps/api/src/rpc/store.ts`, `apps/api/src/rpc/pg-store.ts`,
`apps/api/src/rpc/pg-vm.ts`, a test under `apps/api/test/`.

**Tests to add**: a contact whose read happens before a state change does not undo the change.

## Risks & Considerations

- `touch` on an unknown VM writes nothing (as today).
