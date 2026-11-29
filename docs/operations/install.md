# Installation

Status: **pending**. Installation does not work end to end yet. `scalia init` does not exist as a command (T021), the VM images are not built or run on hardware (T022 to T026), the agent link has not run against a control VM (T028), and CLI login is a stub (T052).

This guide follows ADR-024 (topology), ADR-029 (Postgres with Patroni and a witness VM), and ADR-030 (storage per organization). The init plan exists in code (`apps/api/src/init/plan.ts`, `planInit`): it lists the steps as data and holds no key material. The runner that executes it does not exist yet. When it does, check this guide against it.

The reference for each process is in [processes.md](processes.md): the panel, the two agent processes, their variables, the systemd units and the first-boot order. The TLS proxy in front of the panel and the registration flow are in [panel-proxy.md](panel-proxy.md). The Caddy version the images pin is checked in [caddy-version.md](caddy-version.md).

## 1. What the operator prepares

| Item | Purpose | Status |
|---|---|---|
| 2 control VMs (role `control`) | Panel, its migrate step and TLS proxy (stateless, two instances), panel Postgres (primary and standby), etcd, Zot | Pending: T023, T025, T026, T028 (images build; the proxy is in the image, not yet run on a VM) |
| 1 witness VM | Third etcd member (ADR-029) | Pending: T024 |
| S3 bucket with Object Lock | Backups of the panel and of databases (ADR-030) | Pending: T064 (validation and Object Lock) |
| OIDC provider | SSO login with 2FA (RF-02) | Partial: T047 (device flow), T052 (CLI) |
| Cloudflare zone (optional) | Tunnel and Cloudflare Access (RF-32, RF-33) | Phase 2, no phase 1 task |
| App VMs (roles `worker`, `edge`) | Run the apps | Pending: T022 |

Rules:

- Control VMs need a TPM. The KEK and the intermediate CA are sealed to each VM's TPM (ADR-024).
- Control VMs have no SSH. Administrative access goes through the WireGuard mesh or Cloudflare Access (ADR-024).
- The root CA stays offline. Shamir shares are kept offline (RNF-06). Creating a new control VM requires gathering the shares (ADR-024).
- Each control VM needs a name for the panel (`PANEL_HOST`) and a server certificate for that name, whose file holds the full chain (leaf and intermediate). Agents reach the panel by that name on port 8443 (see [panel-proxy.md](panel-proxy.md)).
- Each app VM needs a name for the panel as well (`PANEL_HOST` in `/etc/scalia/agent.env`). The agent refuses an `http` panel address.

## 2. Order of steps

1. Create the S3 bucket with Object Lock and its credential. Under ADR-030 the panel will generate a minimal policy scoped to the bucket and prefix, without `DeleteBucket`. Without Object Lock, the panel will warn that the backup can be deleted by anyone holding the credential. Pending (T064).
2. Build the images and bring up the etcd members (three, mTLS) and the panel Postgres with Patroni on the control VMs, with the witness VM for etcd (T023, T024, T025). Configure Zot with S3 (T026). All pending.
3. Run `scalia init` as root on the first control VM, with removable media mounted for `--root-ca-dir`. It creates the root CA, the intermediate agent CA, the KEK and the first admin (section 3).
4. Render the environment files on each control VM: `/etc/scalia/migrate.env` (only `SCALIA_DB_URL`), `/etc/scalia/panel.env` (the panel's settings, with the Better Auth secret), `/etc/scalia/panel-proxy.env` and the others listed in [processes.md](processes.md#4-first-boot-order). Each one is owned by root and rendered from a template in `images/bootc/control/config/env/`: mode `0600` for every file that holds a secret, and `0644` for `control.env`, which holds only the WireGuard address.
5. Start the control VM. The migrate unit applies the database migrations on its own before the panel starts (`scalia-panel-migrate.service`, [processes.md](processes.md#schema-step-migrate)). The panel then refuses to start while any migration is pending, so the order is enforced, not left to the operator. Then the panel, then its TLS proxy. The panel refuses with a message for each missing variable. Pending (T028 for the proxy on a VM). Start order: [processes.md, section 4](processes.md#4-first-boot-order).
6. Log in to the CLI with the device flow (pending, T047 and T052). The CLI does not connect to a panel yet.
7. Create the app VMs. Issue an enrollment token as described in the [VM runbook](runbook-vm.md). Write it into `/etc/scalia/agent.env` as `SCALIA_REGISTRATION_TOKEN` and start the agent. The unit `scalia-agent-net.service` runs as `scalia-agent`; `scalia-agent-exec.service` runs as root and serves the exec socket to the `scalia-agent` group (`SCALIA_EXEC_GROUP`, default `scalia-agent`, created by `sysusers.d`). Registration writes the VM's identity. The link to the panel starts after registration, once the agent presents its certificate. Pending: T022 and T028 on hardware.
8. Remove `SCALIA_REGISTRATION_TOKEN` from `/etc/scalia/agent.env` after the VM has registered, and restart `scalia-agent-net.service`.
9. Each organization connects its own storage with `scalia storage connect`. Validation is pending (T064).

## 3. What `scalia init` does

`apps/cli/src/init/plan.ts` lists the steps, in this order:

- create the root CA and the intermediate agent CA in memory (`apps/api/src/cli/agent-ca.ts`). The root key and certificate are written only to `--root-ca-dir` (`root-ca.key` at 0400, `root-ca.pem`); take that media off the host after the run. The intermediate goes to `--agent-ca-cert` and `--agent-ca-key` (defaults `/etc/scalia/agent-ca.pem` and `/etc/scalia/agent-ca.key`, the key at 0400 owned by the panel's user), the files `SCALIA_AGENT_CA_CERT` and `SCALIA_AGENT_CA_KEY` name;
- generate the KEK and split it into Shamir shares;
- write the KEK file (`--kek-file`, 0400, owned by the panel's user);
- create the first admin;
- print one share per holder.

Every file is created exclusively: a second run never overwrites a CA or a KEK. A run that stops before the admin exists removes the files it wrote, so the rerun starts clean.

Not done by `scalia init`: the operator's own storage (ADR-030) is connected afterwards with `scalia storage connect`, and the other control VMs get the intermediate files and the KEK file from the operator. No TPM sealing (the user's decision: LUKS file vault).

## 4. After installation

- Panel Postgres failover is automatic, with Patroni (ADR-029). The manual promotion command from ADR-024 was replaced.
- The panel is not on the traffic path. If it goes down, the apps stay up (ADR-002, RNF-11).
- An app VM that loses the panel keeps running its last saved state. It reconnects when the panel is back (ADR-022, [processes.md](processes.md#2-agent)).
- Telemetry is optional. Set `SCALIA_OTLP_LOGS_ENDPOINT`, `SCALIA_OTLP_TOKEN_FILE` and `SCALIA_ENVIRONMENT` in `/etc/scalia/panel.env` to send the panel's logs to VictoriaLogs (ADR-034). The variables are in [processes.md](processes.md#1-panel).

## Pending on this page

T020 and T021 (KEK sealing, `scalia init` command and runner, the CA files for the panel), T022 to T026 (VM images and configuration), T028 (the agent link and the proxy on a control VM; the proxy is in the image), T047 and T052 (login), T064 (storage), T075 (`scalia vm token`, see the VM runbook).
