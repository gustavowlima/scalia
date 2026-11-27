# Installation

Status: **pending**. Installation does not work end to end yet. `scalia init` does not exist as a command (T021), the VM images are not built (T022 to T026), and CLI login is a stub (T052).

This guide follows ADR-024 (topology), ADR-029 (Postgres with Patroni and a witness VM), and ADR-030 (storage per organization). The init plan exists in code (`apps/api/src/init/plan.ts`, `planInit`): it lists the steps as data and holds no key material. The runner that executes it does not exist yet. When it does, check this guide against it.

## 1. What the operator prepares

| Item | Purpose | Status |
|---|---|---|
| 2 control VMs (role `control`) | Panel (stateless, two instances), panel Postgres (primary and standby), etcd, Zot | Pending: T023, T025, T026 |
| 1 witness VM | Third etcd member (ADR-029) | Pending: T024 |
| S3 bucket with Object Lock | Backups of the panel and of databases (ADR-030) | Pending: T064 (validation and Object Lock) |
| OIDC provider | SSO login with 2FA (RF-02) | Partial: T047 (device flow), T052 (CLI) |
| Cloudflare zone (optional) | Tunnel and Cloudflare Access (RF-32, RF-33) | Phase 2, no phase 1 task |
| App VMs (roles `worker`, `edge`) | Run the apps | Pending: T022 |

Rules:

- Control VMs need a TPM. The KEK and the intermediate CA are sealed to each VM's TPM (ADR-024).
- Control VMs have no SSH. Administrative access goes through the WireGuard mesh or Cloudflare Access (ADR-024).
- The root CA stays offline. Shamir shares are kept offline (RNF-06). Creating a new control VM requires gathering the shares (ADR-024).

## 2. Order of steps

1. Create the S3 bucket with Object Lock and its credential. Under ADR-030 the panel will generate a minimal policy scoped to the bucket and prefix, without `DeleteBucket`. Without Object Lock, the panel will warn that the backup can be deleted by anyone holding the credential. Pending (T064).
2. Build the images and bring up the control VMs and the witness. Configure the 3-node etcd with mTLS and the panel Postgres with Patroni (T023, T024, T025). Configure Zot with S3 (T026). All pending.
3. Run `scalia init` (pending, T021). The command is not in `apps/cli/src/commands/` yet.
4. Log in to the CLI with the device flow (pending, T047 and T052). The CLI does not connect to a panel yet.
5. Create the app VMs. Issue an enrollment token as described in the [VM runbook](runbook-vm.md). Pending.
6. Each organization connects its own storage with `scalia storage connect`. Validation is pending (T064).

## 3. What `scalia init` will do

Pending (T021). The steps below come from ADR-024 and ADR-030. The plan in `apps/api/src/init/plan.ts` lists them in this order:

- generate the root CA and keep it offline;
- generate the KEK and split it into Shamir shares;
- seal the KEK and the intermediate CA to the TPM of each control VM;
- create the first admin;
- connect the operator's storage, used by backups of the panel, Zot and the audit trail (ADR-030);
- register the control VMs.

## 4. After installation

- Panel Postgres failover is automatic, with Patroni (ADR-029). The manual promotion command from ADR-024 was replaced.
- The panel is not on the traffic path. If it goes down, the apps stay up (ADR-002, RNF-11).

## Pending on this page

T021 (`scalia init` command and runner), T022 to T026 (VM images and configuration), T047 and T052 (login), T064 (storage), T075 (`scalia vm token`, see the VM runbook).
