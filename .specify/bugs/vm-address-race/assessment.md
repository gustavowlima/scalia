# Bug Assessment: two VMs registering at once can get the same WireGuard address or replica block

- **Slug**: vm-address-race
- **Created**: 2026-11-29
- **Source**: `docs/debt.md` (row "O endereço WireGuard da VM é escolhido no registro sem trava"), checked against the code
- **Verdict**: valid
- **Severity**: medium (two VMs on one mesh address, or two VMs giving replicas the same /22, break their traffic)

## Symptom

`apps/api/src/agent/register.ts` reads the held addresses and blocks, picks the first free one, and inserts the VM. Two
registrations in the same instant read the same set and insert the same `wg_ip` and `replica_block`. Nothing in the database
refuses it. Expected: the database refuses a repeated address or block, and the registration that lost picks again.

## Proposed Remediation

**Preferred**: one store step, `vms.allocate`, that reads the held blocks and addresses, lets the caller pick (the pure
`firstFreeIndex` and `nextVmWgIp`), and inserts the VM. Postgres runs it in one transaction under an advisory lock, so two panels
on the same database serialize; the in-memory store runs it without an await between the read and the write.

**Alternatives**: unique partial indexes on `vm.wg_ip` and `vm.replica_block`. Not taken: the deploy test fixtures seed every
worker with the same block in a shared test database, and the index would refuse them.

**Tests to add**: two registrations at the same instant get different addresses and blocks.
