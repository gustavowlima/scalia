# Installation

Status: **validated on OrbStack**. The agent installer (section 5) and the control plane installer (section 6) ran on fresh machines (`specs/001-foundation-mvp/e2e-orbstack.md`), with a Patroni failover. Login uses the device flow (`scalia login`); OIDC SSO (T047) is postponed.

This guide follows ADR-024 (topology), ADR-029 (Postgres with Patroni and a witness VM), and ADR-030 (storage per organization). `scalia init` (`apps/cli/src/init/`) runs the init plan; on an installed control node it runs the step binaries from `SCALIA_INIT_STEPS_DIR` (section 6).

The reference for each process is in [processes.md](processes.md): the panel, the two agent processes, their variables, the systemd units and the first-boot order. The TLS proxy in front of the panel and the registration flow are in [panel-proxy.md](panel-proxy.md). The Caddy version the images pin is checked in [caddy-version.md](caddy-version.md).

## 1. What the operator prepares

| Item | Purpose | Status |
|---|---|---|
| 2 control VMs (role `control`) | Panel, its migrate step and TLS proxy (stateless, two instances), panel Postgres (primary and standby), etcd, Zot | `packaging/control/install.sh` (section 6) |
| 1 witness VM | Third etcd member (ADR-029) | `install.sh` with the witness directory (section 6) |
| S3 bucket with Object Lock | Backups of the panel and of databases (ADR-030) | `scalia storage connect` validates it and detects Object Lock (T064) |
| OIDC provider | SSO login with 2FA (RF-02) | Partial: T047 (device flow), T052 (CLI) |
| Cloudflare zone (optional) | Tunnel and Cloudflare Access (RF-32, RF-33) | Phase 2, no phase 1 task |
| App VMs (roles `worker`, `edge`) | Run the apps | Any systemd Linux host with Podman 4.4 or newer; `packaging/agent/install.sh` installs the agent (spec `os-agnostic-hosts`) |

Rules:

- Control VMs need a TPM. The KEK and the intermediate CA are sealed to each VM's TPM (ADR-024).
- Control VMs have no SSH. Administrative access goes through the WireGuard mesh or Cloudflare Access (ADR-024).
- The root CA stays offline. Shamir shares are kept offline (RNF-06). Creating a new control VM requires gathering the shares (ADR-024).
- Each control VM needs a name for the panel (`PANEL_HOST`) and a server certificate for that name, whose file holds the full chain (leaf and intermediate). Agents reach the panel by that name on port 8443 (see [panel-proxy.md](panel-proxy.md)).
- Each app VM needs a name for the panel as well (`PANEL_HOST` in `/etc/scalia/agent.env`). The agent refuses an `http` panel address.

## 2. Order of steps

1. Create the S3 bucket with Object Lock and its credential. Under ADR-030 the panel will generate a minimal policy scoped to the bucket and prefix, without `DeleteBucket`. Without Object Lock, the panel will warn that the backup can be deleted by anyone holding the credential. Pending (T064).
2. Install the control plane: make the cluster bundle, install the witness and the two control nodes, run `scalia init` on the first, copy its files to the second (section 6).
3. The migrate unit applies the database migrations on its own before the panel starts (`scalia-panel-migrate.service`, [processes.md](processes.md#schema-step-migrate)); the panel refuses to start while any migration is pending.
4. Agents trust the cluster's control CA (`<bundle>/ca/ca.crt`, `install.sh --panel-ca` on the VMs) and reach the panel through either proxy on port 8443.
5. Optional panel settings (`SCALIA_POSTGRES_IMAGE`, telemetry, ACME, Cloudflare) go in a file passed with `--panel-env`.
6. Log in to the CLI with the device flow: `scalia login --panel https://<PANEL_HOST>:8443`, approved in the panel by a user with 2FA (T052). OIDC SSO is postponed (T047).
7. Create the app VMs on any systemd Linux distribution (section 5). Issue an enrollment token as described in the [VM runbook](runbook-vm.md), save it to a file, and run `install.sh` with it. Registration writes the VM's identity. The link to the panel starts after registration, once the agent presents its certificate.
8. Remove `SCALIA_REGISTRATION_TOKEN` from `/etc/scalia/agent.env` after the VM has registered, and restart `scalia-agent-net.service`. Running `install.sh` again without `--token-file` does the same: it rewrites `agent.env` and keeps the VM's identity.
9. Each organization connects its own storage with `scalia storage connect`, which writes, reads, lists and deletes a test object and reports Object Lock (T064).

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

1. Install the host tools. `install.sh --check` lists what is missing, with the package name on Debian/Ubuntu and on Fedora/RHEL, and changes nothing: systemd, Podman 4.4 or newer (Quadlet), `runsc` (gVisor, with its `gvisor-bin` helpers), cosign (the replica image signature check), nftables, wireguard-tools, iproute2, cryptsetup, util-linux, e2fsprogs, curl, procps.
2. Copy `packaging/agent/` and the `agent-exec` binary to the host, then run as root:

   ```
   ./install.sh --panel-url https://<PANEL_HOST>:8443 --panel-ca panel-ca.pem \
     --agent-exec ./agent-exec --agent-net-image <registry>/scalia/agent-net@sha256:... \
     --token-file token.txt --signing-key cosign.pub
   ```

   On an edge VM add `--edge --caddy-image <registry>/scalia/caddy@sha256:...`. The token is read from a file, never from the command line.

   `--registry-host zot.example.com:5443` names the Zot proxy: the VM then pulls with its own certificate (the proxy maps `CN=vm-<id>` to Zot's read-only user); the identity key is only ever written to RAM for it.

   `--signing-key` is the organization's cosign public key. agent-exec starts only images signed by a key in `/etc/scalia/trust`, so the first install refuses without it. Each key is one file named by its digest: passing a new key on an upgrade adds it next to the others (rotation), and removing an old one is a manual step on the VM. The panel never sends keys (spec `vm-trust-key`).

   `--vault` picks where the VM's secrets are sealed: `luks` (the default) and `tpm2` need a usable TPM; `file` keeps the key on the root disk and needs `--vault-confirm root-disk-file-vault`. The agent provisions the vault on its first start and opens the volume itself.
3. What it installs: the `scalia-agent` user (`sysusers.d`), the directories (`tmpfiles.d`), the kernel settings, the container runtimes (`crun`, `runsc`), the `containers` id ranges in `/etc/subuid` and `/etc/subgid` that `UserNS=auto` takes each replica's ids from (added only when absent), `agent-exec` as a host unit running as root, and `agent-net` (and Caddy on an edge) as Podman Quadlet services. Their units are listed in [processes.md](processes.md#3-systemd-units).
4. Upgrade: run `install.sh` again with the new binary and image digests. It restarts `agent-exec` and `agent-net` on the new versions, keeps `/var/lib/scalia` and `/var/lib/scalia-exec` (identity, vault, replicas), the trusted keys and the vault choice in `agent.env`, and drops a registration token once the VM has registered.

## 6. Installing the control plane

Two control nodes and a witness (ADR-029), each any systemd Linux host (spec `control-install`). Postgres, Patroni, etcd and HAProxy come from the distribution; the proxies (our Caddy image), Zot and VictoriaLogs/Metrics run as Podman Quadlet services from images by digest (`packaging/control/images.env`). Nodes talk to each other with TLS (etcd mTLS, Patroni REST, Postgres `hostssl`), so no WireGuard is needed between them.

1. On the operator's machine, once per cluster:

   ```
   packaging/control/bundle.sh --out ./scalia-control --control c1=10.0.0.11 --control c2=10.0.0.12 \
     --witness w1=10.0.0.13 --panel-host panel.example.com --zot-host registry.example.com
   packaging/control/build-panel.sh --out ./panel-dist --target bun-linux-x64
   ```

   The bundle holds a control CA, each node's certificates and the shared passwords. Keep `scalia-control/ca` offline; copy only `scalia-control/<node>` to each node. `scalia-control/ci` holds CI's client certificate for pushes to Zot.
2. Install the host tools; `install.sh --node-dir <dir> --check` names what is missing. A control node needs etcd, Patroni (with the `etcd` and `psycopg2` Python modules), the PostgreSQL server, HAProxy and Podman 4.4 or newer; the witness needs etcd.
3. Install the witness, then both control nodes, as root:

   ```
   packaging/control/install.sh --node-dir ./w1 --peer-cidr 10.0.0.0/24
   packaging/control/install.sh --node-dir ./c1 --peer-cidr 10.0.0.0/24 --panel-dist ./panel-dist \
     --caddy-image <registry>/scalia/caddy@sha256:... --s3-endpoint https://s3.example.com --s3-bucket scalia-zot \
     --s3-region us-east-1 --s3-credentials-file s3.env [--panel-env panel-extra.env]
   ```

   etcd forms its three-member cluster, Patroni elects a primary and streams to the other node, and the router (`scalia-pg-router`, HAProxy on 127.0.0.1:6432) sends the panel's connections to whichever node is primary.
4. On the first control node, run `scalia init` as root (section 3) with `--kek-file /etc/scalia/kek --agent-ca-cert /etc/scalia/agent-ca.pem --agent-ca-key /etc/scalia/agent-ca.key`. Copy those three files to the second node, keeping owner and mode, then run `install.sh` again on both: the panel and its proxy start once the files exist, and the Zot proxy starts trusting the agents' certificates.
5. Upgrade: run `install.sh` again with a new `--panel-dist` or image digests. The etcd and Postgres data and the panel's files are kept.

## Pending on this page

T047 (OIDC SSO, postponed by the developer).
