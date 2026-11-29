# Installation

Status: **pending**. Installation does not work end to end yet. `scalia init` does not exist as a command (T021), the control VMs have no installer yet (T023 to T026; their units and configs are in `packaging/control/`), the agent link has not run against a control VM (T028), and CLI login is a stub (T052).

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
| App VMs (roles `worker`, `edge`) | Run the apps | Any systemd Linux host with Podman 5.0 or newer; `packaging/agent/install.sh` installs the agent (spec `os-agnostic-hosts`) |

Rules:

- Control VMs need a TPM. The KEK and the intermediate CA are sealed to each VM's TPM (ADR-024).
- Control VMs have no SSH. Administrative access goes through the WireGuard mesh or Cloudflare Access (ADR-024).
- The root CA stays offline. Shamir shares are kept offline (RNF-06). Creating a new control VM requires gathering the shares (ADR-024).
- Each control VM needs a name for the panel (`PANEL_HOST`) and a server certificate for that name, whose file holds the full chain (leaf and intermediate). Agents reach the panel by that name on port 8443 (see [panel-proxy.md](panel-proxy.md)).
- Each app VM needs a name for the panel as well (`PANEL_HOST` in `/etc/scalia/agent.env`). The agent refuses an `http` panel address.

## 2. Order of steps

1. Create the S3 bucket with Object Lock and its credential. Under ADR-030 the panel will generate a minimal policy scoped to the bucket and prefix, without `DeleteBucket`. Without Object Lock, the panel will warn that the backup can be deleted by anyone holding the credential. Pending (T064).
2. Bring up the etcd members (three, mTLS) and the panel Postgres with Patroni on the control VMs, with the witness VM for etcd (T023, T024, T025). Configure Zot with S3 (T026). All pending.
3. Run `scalia init` as root on the first control VM, with removable media mounted for `--root-ca-dir`. It creates the root CA, the intermediate agent CA, the KEK and the first admin (section 3).
4. Render the environment files on each control VM: `/etc/scalia/migrate.env` (only `SCALIA_DB_URL`), `/etc/scalia/panel.env` (the panel's settings, with the Better Auth secret), `/etc/scalia/panel-proxy.env` and the others listed in [processes.md](processes.md#4-first-boot-order). Each one is owned by root and rendered from a template in `packaging/control/env/`: mode `0600` for every file that holds a secret, and `0644` for `control.env`, which holds only the WireGuard address.
5. Start the control VM. The migrate unit applies the database migrations on its own before the panel starts (`scalia-panel-migrate.service`, [processes.md](processes.md#schema-step-migrate)). The panel then refuses to start while any migration is pending, so the order is enforced, not left to the operator. Then the panel, then its TLS proxy. The panel refuses with a message for each missing variable. Pending (T028 for the proxy on a VM). Start order: [processes.md, section 4](processes.md#4-first-boot-order).
6. Log in to the CLI with the device flow (pending, T047 and T052). The CLI does not connect to a panel yet.
7. Create the app VMs on any systemd Linux distribution (section 5). Issue an enrollment token as described in the [VM runbook](runbook-vm.md), save it to a file, and run `install.sh` with it. Registration writes the VM's identity. The link to the panel starts after registration, once the agent presents its certificate.
8. Remove `SCALIA_REGISTRATION_TOKEN` from `/etc/scalia/agent.env` after the VM has registered, and restart `scalia-agent-net.service`. Running `install.sh` again without `--token-file` does the same: it rewrites `agent.env` and keeps the VM's identity.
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

## 5. Installing the agent on an app or edge VM

The operating system is the operator's choice; Scalia ships only its agent (spec `os-agnostic-hosts`). The panel shows each VM's distribution, version and kernel, and an OS upgrade is the operator's job: the VM stays `ready` across it.

1. Install the host tools. `install.sh --check` lists what is missing, with the package name on Debian/Ubuntu and on Fedora/RHEL, and changes nothing: systemd, Podman 5.0 or newer (Quadlet; on Podman 4.9 a replica started by systemd is refused by `UserNS=auto`), `runsc` (gVisor, with its `gvisor-bin` helpers), cosign (the replica image signature check), nftables, wireguard-tools, iproute2, cryptsetup, util-linux, e2fsprogs, curl, procps. Ubuntu 24.04 ships Podman 4.9: install a newer Podman, or use a distribution that ships 5 (Debian 13, Ubuntu 26.04, Fedora, RHEL 9).
2. Copy `packaging/agent/` and the `agent-exec` binary to the host, then run as root:

   ```
   ./install.sh --panel-url https://<PANEL_HOST>:8443 --panel-ca panel-ca.pem \
     --agent-exec ./agent-exec --agent-net-image <registry>/scalia/agent-net@sha256:... \
     --token-file token.txt
   ```

   On an edge VM add `--edge --caddy-image <registry>/scalia/caddy@sha256:...`. The token is read from a file, never from the command line.

   `--vault` picks where the VM's secrets are sealed: `luks` (the default) and `tpm2` need a usable TPM; `file` keeps the key on the root disk and needs `--vault-confirm root-disk-file-vault`. The agent provisions the vault on its first start and opens the volume itself.
3. What it installs: the `scalia-agent` user (`sysusers.d`), the directories (`tmpfiles.d`), the kernel settings, the container runtimes (`crun`, `runsc`), the `containers` id ranges in `/etc/subuid` and `/etc/subgid` that `UserNS=auto` takes each replica's ids from (added only when absent), `agent-exec` as a host unit running as root, and `agent-net` (and Caddy on an edge) as Podman Quadlet services. Their units are listed in [processes.md](processes.md#3-systemd-units).
4. Upgrade: run `install.sh` again with the new binary and image digests. It restarts `agent-exec` and `agent-net` on the new versions, keeps `/var/lib/scalia` and `/var/lib/scalia-exec` (identity, vault, replicas) and the vault choice in `agent.env`, and drops a registration token once the VM has registered.

## Pending on this page

T020 and T021 (KEK sealing, `scalia init` command and runner, the CA files for the panel), T023 to T026 (control VM installation), T028 (the agent link and the proxy on a control VM; the proxy is in the image), T047 and T052 (login), T064 (storage), T075 (`scalia vm token`, see the VM runbook).
