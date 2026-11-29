# Processes: panel and agent

Status: **checked on OrbStack** (agent and control plane installers, `specs/001-foundation-mvp/e2e-orbstack.md`). This page is the reference for the processes an operator runs: the panel (`apps/api`) on the control VMs, and the agent (`apps/agent`) on the app VMs, which is two processes: `agent-net` (unprivileged) and `agent-exec` (root). Every variable name, flag, path and unit name below was checked against the code and the files in `packaging/`. The steps that bring the VMs up are in the [install guide](install.md). The TLS proxy in front of the panel and the registration flow are in [panel-proxy.md](panel-proxy.md). The VM runbook is [runbook-vm.md](runbook-vm.md).

## 1. Panel

### Start

- From a checkout: `bun run start` in `apps/api` (`bun src/index.ts`). The schema step is `bun run db:migrate` (`bun src/db/migrate.ts`).
- On a control VM: `/usr/libexec/scalia/scalia-api`, built from `apps/api/src/index.ts` (`PANEL_ENTRY`), and `/usr/libexec/scalia/scalia-migrate`, built from `apps/api/src/db/migrate.ts` (`MIGRATE_ENTRY`). The panel unit sets `SCALIA_WEB_DIST=/usr/share/scalia/web` and `SCALIA_MIGRATIONS_DIR=/usr/share/scalia/migrations`.

### Settings

The panel reads its settings from the environment. It refuses to start when a required one is missing or wrong: it prints one line per problem, `scalia api: refusing to start: <cause>` followed by `fix: <how to fix it>`, lists every problem in one go, and exits with code 1.

Required (`apps/api/src/index.ts`, `REQUIRED`):

| Variable | What it is | Refusal when missing or wrong |
|---|---|---|
| `SCALIA_DB_URL` | Postgres URL of the panel database | `SCALIA_DB_URL is not set` |
| `BETTER_AUTH_SECRET` | Secret that signs sessions. At least 32 characters | `is not set`; a shorter value stops the start with `BETTER_AUTH_SECRET is N characters, below the minimum of 32` (checked when auth starts, after the CA files load) |
| `BETTER_AUTH_URL` | Public address of the panel, for example `https://panel.example.com`. The code does not check the scheme; use `https` | `BETTER_AUTH_URL is not set` |
| `SCALIA_AGENT_CA_CERT` | PEM file of the intermediate agent CA certificate | `is not set`; a file that does not load stops the start with `the agent CA files do not load` |
| `SCALIA_AGENT_CA_KEY` | PKCS#8 PEM file of the intermediate agent CA key | `is not set`; same load check as the certificate |

Optional:

| Variable | Default | Meaning |
|---|---|---|
| `SCALIA_API_HOST` | `127.0.0.1` | Address the HTTP server binds to. Keep it on loopback: the TLS proxy is the only front |
| `SCALIA_API_PORT` | `8080` | Port of the HTTP server. Must be 1 to 65535, otherwise refused with `is not a port number` |
| `SCALIA_WEB_DIST` | unset | Directory of the built web app. When set, the panel serves it |
| `SCALIA_PANEL_VERSION` | `0.0.0` | Version the panel reports to agents at registration |
| `SCALIA_MIGRATIONS_DIR` | `migrations` next to `db/migrate.ts` | Folder of the migrations. The preflight and the schema step both read it |
| `SCALIA_METRICS_URL` | unset | Base URL of VictoriaMetrics, for example `http://127.0.0.1:8428` (ADR-034, T079). The panel writes the replica counters the agents push (`agent.metrics`) and reads them for `metrics.query`. Run VictoriaMetrics on the control VM, on loopback, with `-retentionPeriod=30d`; the agents never reach it. Unset: pushed counters are dropped and `metrics.query` answers a `Conflict` that names this setting |
| `SCALIA_POSTGRES_IMAGE` | unset | The Scalia Postgres image by digest (`images/postgres`, for example `registry.internal/scalia-postgres@sha256:…`) that managed databases run (T067). The panel provisions each database `database.create` records on a ready worker of its organization: placement on the environment's pair, `secrets.deliver`, `image.pull`, then `db.create`, which answers once the first full backup is in the encrypted repo. Unset: every new database is marked `failed` with a cause that names this setting |

Telemetry (`apps/api/src/otel.ts`, ADR-034). It is off unless `SCALIA_OTLP_LOGS_ENDPOINT` is set:

| Variable | Meaning | Refusal |
|---|---|---|
| `SCALIA_OTLP_LOGS_ENDPOINT` | OTLP base URL of VictoriaLogs, for example `https://victorialogs.example.internal:9428/insert/opentelemetry`. evlog appends `/v1/logs` | not a URL; `https` is required, and `http` only for `127.0.0.1` or `localhost` |
| `SCALIA_OTLP_TOKEN_FILE` | File with the bearer token for that endpoint. Required when the endpoint is set. The process reads it at start, so it must be readable by the `scalia-panel` user | unset; the file does not exist; the file is empty |
| `SCALIA_ENVIRONMENT` | `dev`, `staging` or `prod`. Sent as `deployment.environment.name` | required when the endpoint is set; any other value is refused |

Routes the process serves: `GET /health`, `/rpc` (requests) and `/rpc/ws` (streams, WebSocket), `/api/auth/*` (Better Auth), `GET /agent/sync` (WebSocket) and `POST /agent/register`. The agent routes are behind the TLS proxy (section 2 of [panel-proxy.md](panel-proxy.md)).

### What the process does, in order

1. Reads and checks the settings above. Every problem is listed, then it exits with 1.
2. **Preflight** (`preflight` in `apps/api/src/index.ts`). It reads the telemetry settings and creates the OTLP drain when they are set. Then it compares the migrations folder with the database journal. If any migration is pending, it refuses with `N migration(s) are not applied to the panel database` and exits with 1. The panel does not migrate by itself.
3. Loads the intermediate agent CA from its two files.
4. Opens the Postgres store and reads the audit chain heads, so the hash chains continue after a restart. The audit drain is installed; the telemetry drain is added beside it.
5. Creates the auth layer, the agent hub, and the HTTP server.
6. Starts the scheduled jobs: backup alerts and certificate renewal.

A failure in the server or the jobs ends the process. `SIGTERM` and `SIGINT` close the server and flush the audit drain before exit.

### Schema step (migrate)

`apps/api/src/db/migrate.ts` applies the pending migrations in one transaction and exits 0 (`schema is up to date` or `applied N migration(s)`). It exits 1 with the cause and the fix when it cannot. It reads only `SCALIA_DB_URL` and `SCALIA_MIGRATIONS_DIR`.

On a control VM this is `scalia-panel-migrate.service`, a oneshot that runs before the panel on every start. It has its own env file, `/etc/scalia/migrate.env`, with only `SCALIA_DB_URL` (the template is `packaging/control/env/migrate.env.tmpl`). The panel's env file holds the Better Auth secret and the agent CA paths, and the migrate step does not read it.

### Known gaps

- **Renewal always fails.** The renewal job has no ACME account, no data key and no edge routes, so each renewal fails with that cause and the backup and renewal alerts fire inside the 21-day window (`apps/api/src/index.ts`, `renewalNotConfigured`).
- **Agent CA files have no source.** The CA key is meant to be sealed to the TPM (T020, not done). Until then the two files come from provisioning, and the docs do not define where they come from.
- **`BETTER_AUTH_URL` is not checked for `https`.** The panel does not refuse an `http` address. Provisioning must write an `https` address.

## 2. Agent

The agent is two processes (ADR-007). Both are built from `apps/agent`. Any systemd Linux host runs them; the operating system is not ours (spec `os-agnostic-hosts`). `packaging/agent/install.sh` installs them:

| Process | Entry | User | What it does |
|---|---|---|---|
| `agent-net` | `apps/agent/src/main.ts` | `scalia-agent` | Boot recovery, registration, the panel link (wss with the VM's certificate), the DNS server. It never runs a privileged command: every operation goes to `agent-exec` over the exec socket |
| `agent-exec` | `apps/agent/src/exec-main.ts` | `root` | Serves the exec socket. It runs only the closed operation list (`packages/contracts/src/agent-exec.ts`). It never runs a shell string |

### Start

- From a checkout: `bun run start` in `apps/agent` (`bun run src/main.ts`) for `agent-net`. `agent-exec` runs as root from `src/exec-main.ts`; it refuses to start as anyone else.
- On a host installed with `install.sh`: `scalia-agent-exec.service` runs the binary `/usr/libexec/scalia/agent-exec` on the host (it administers the host as root). `scalia-agent-net.service` is a Podman Quadlet service (`/etc/containers/systemd/scalia-agent-net.container`) that runs the `agent-net` image (`images/agent-net/Containerfile`) with host network, as the `scalia-agent` uid and gid, with only `NET_BIND_SERVICE`. On an edge, Caddy is a Quadlet service too (`scalia-caddy.container`, image `images/caddy/Containerfile`).

### Settings: agent-net

Each setting is a flag or an environment variable. A flag wins over the variable. Flags use the form `--name=value` only. Any other argument is refused.

| Setting | Flag | Environment | Default | Refused when |
|---|---|---|---|---|
| Panel base URL | `--panel-url` | `SCALIA_PANEL_URL` | `https://127.0.0.1:8443` | not a URL, or not `https:`. The registration token and the link's certificate must not travel in clear |
| State directory | `--state-dir` | `SCALIA_STATE_DIR` | `/var/lib/scalia/state` | not an absolute path |
| Exec socket | `--exec-socket` | `SCALIA_EXEC_SOCKET` | `/run/scalia/agent-exec.sock` | not an absolute path |
| DNS server bind | `--dns-bind` | `SCALIA_DNS_BIND` | unset: DNS is off | not `IPv4:port`, for example `10.96.0.1:53` (the bridge gateway) |
| Registration token | not a flag | `SCALIA_REGISTRATION_TOKEN` | unset | never refused. Environment only, so the token does not show in the process list |
| Image registry | not a flag | `SCALIA_REGISTRY_HOST` | unset: no registry credentials | refused by agent-exec when not `hostname[:port]`. With it, agent-exec writes Podman's client credentials for that host from the VM's certificate (spec `registry-pull`): the key, certificate and panel CA in `/run/scalia/registry/<host>` (RAM), linked from `/etc/containers/certs.d/<host>/`; again after each renewal |

Notes:

- The default panel URL points at loopback, so a bare start never reaches a remote panel. The template for `/etc/scalia/agent.env` (`packaging/agent/env/agent.env.tmpl`) sets `SCALIA_PANEL_URL=https://<PANEL_HOST>:8443`. `PANEL_HOST` is the panel's name, not its IP (see [panel-proxy.md](panel-proxy.md)).
- The link itself is `wss:` on the same host, derived from the `https:` URL.
- A refusal exits with code 2 and prints `configuration refused: <cause>. Fix: <how>`. A failure while running exits with code 1. A stop on `SIGTERM` or `SIGINT` exits with code 0.

### Settings: agent-exec

`agent-exec` takes no arguments; a flag is refused. It reads two environment variables, both with defaults, and the app unit sets neither:

| Variable | Default | Meaning |
|---|---|---|
| `SCALIA_EXEC_SOCKET` | `/run/scalia/agent-exec.sock` | Socket it serves. Must be absolute |
| `SCALIA_EXEC_GROUP` | `scalia-agent` | Group allowed to open the socket. Must exist (created by `packaging/agent/sysusers.d/scalia-agent.conf`) |

Socket and directory: the socket directory `/run/scalia` is root-owned, mode `0755`; the socket is owned by `root:scalia-agent` with mode `0660` (`apps/agent/src/exec/exec-socket.ts`). Only root and the `scalia-agent` group, which is the `agent-net` user alone, can connect. `agent-exec` refuses to start when it is not root (`agent-exec must run as root`) or when the group does not exist (`the group ... does not exist`), each with a fix line, and exits with code 2.

### Files in the state directory

| File | Content |
|---|---|
| `desired.json` | Last desired state from the panel, with its version. Used by boot recovery |
| `sync-cursor.json` | Number of the last event the agent acknowledged |
| `identity.json` | `vmId`, `certificatePem` and `panelVersion` from registration. No private key |

The private keys (WireGuard, delivery and the identity key of the link) are made by `agent-exec` and sealed on the VM under `/var/lib/scalia-exec` (ADR-019). `agent-net` gets the identity key only for the TLS handshake, in memory. The app unit's `StateDirectory=scalia` gives `scalia-agent` `/var/lib/scalia`, which holds the three files above.

### What the process does, in order

1. **Boot recovery** from the saved state and the sealed secrets on local disk. This runs without the panel, so the replicas come back while the panel is down. A failure is logged and does not stop the rest.
2. **Registration**, only when `identity.json` does not exist. It needs `SCALIA_REGISTRATION_TOKEN`. Without it, the agent logs `set SCALIA_REGISTRATION_TOKEN ... then start the agent again` and keeps running. With it, the agent posts to `<panel>/agent/register` and retries with backoff from 1 s to 60 s until the panel accepts. On success it writes `identity.json` atomically. The token is not kept.
3. **Panel link**: a WebSocket to `wss://<panel>/agent/sync`, with the VM's certificate from `identity.json` and the key from `agent-exec` (mTLS). It does not start until both exist; the log line says which one is missing. Once started it reconnects with backoff from 0.5 s to 5 s for as long as the process runs.
4. **DNS server** on `SCALIA_DNS_BIND`, only when set. It binds port 53 with `CAP_NET_BIND_SERVICE`, the only capability the unit grants.

The agent logs `agent-net started: panel <url>, exec socket <path>` when the parts are up. Every line passes through the redactor first, so a secret value the agent has learned is not written.

### Known gaps

- **The link needs a registered VM.** Until `identity.json` exists and `agent-exec` has the identity key, the link does not start, and the VM runs its last saved state (ADR-002).

## 3. Systemd units

### Control VM (`packaging/control/`, installed by `install.sh`)

`packaging/control/install.sh` installs these on each control node (spec `control-install`); the witness runs only etcd. Users: `scalia-panel` (`sysusers.d/scalia-control.conf`); `etcd` and `postgres` come with their packages.

| Unit | Kind | Settings file | Runs as | Notes |
|---|---|---|---|---|
| `etcd.service` | host unit | `/etc/etcd/etcd.yaml` | `etcd` | Member of the three-member cluster, mTLS (T023) |
| `scalia-patroni.service` | host unit | `/etc/patroni/patroni.yml`, `/etc/scalia/patroni.env` | `postgres` | Patroni and the panel PostgreSQL; data in `/var/lib/scalia-pg` (T025) |
| `scalia-pg-router.service` | host unit | `/etc/scalia/pg-router.cfg` | dynamic user | HAProxy on 127.0.0.1:6432 to the Patroni primary (`GET /primary`) |
| `scalia-panel-migrate.service` | host unit | `/etc/scalia/migrate.env` | `scalia-panel` | Schema step, oneshot, pulled in by the panel's `Wants=`; it retries until Patroni has a primary |
| `scalia-panel.service` | host unit | `/etc/scalia/panel.env` | `scalia-panel` | Runs `scalia-api`; starts once `scalia init` wrote the KEK and the agent CA. One panel is active at a time (spec `panel-leader`): it serves only while it holds a Postgres advisory lock; the other waits and does not listen, and takes over when the lock's session ends |
| `scalia-panel-proxy.service` | Quadlet | `/etc/scalia/panel-proxy.env` | root, no capabilities but `NET_BIND_SERVICE` | Our Caddy image, `/etc/panel-proxy/Caddyfile`, on `BIND_IP:8443`; forwards to the active panel through each node's internal mTLS site (`BIND_IP:8444`, `CN=panel-peer`) |
| `scalia-zot.service` | Quadlet | `/etc/scalia/zot.env`, `/etc/zot/config.json` | root, no capabilities | Zot on 127.0.0.1:5000, blobs in S3 (T026) |
| `scalia-zot-proxy.service` | Quadlet | `/etc/scalia/zot-proxy.env` | root, `NET_BIND_SERVICE` only | Our Caddy image, mTLS to Zot on `BIND_IP:5443` |
| `victoria-logs.service` | Quadlet | none | root, no capabilities | Platform logs on `BIND_IP:9428` (ADR-034) |
| `victoria-metrics.service` | Quadlet | `/etc/scalia/victoria.env` | root, no capabilities | Replica metrics on `BIND_IP:8428` behind basic auth; the panel writes to both nodes and reads from either (spec `metrics-two-nodes`, ADR-034) |

### App and edge VMs (`packaging/agent/`, installed by `install.sh`)

| Unit | Kind | Settings | Runs as | Notes |
|---|---|---|---|---|
| `scalia-agent-exec.service` | host unit | none (defaults) | `root` | `/usr/libexec/scalia/agent-exec`. Creates `/run/scalia` (0755) and `/var/lib/scalia-exec` (0700). At start it re-applies the sealed mesh config, so `wg0` comes back after a reboot with the panel off (ADR-012) |
| `scalia-agent-net.service` | Quadlet | `/etc/scalia/agent.env` | `scalia-agent` uid/gid | The `agent-net` image, host network, read-only root, only `NET_BIND_SERVICE` |
| `scalia-nftables.service` | host unit | none | root | Applies `/var/lib/scalia-exec/nftables.nft` (ADR-023) |
| `scalia-state-luks.service` | host unit | none | root | Opens the LUKS state vault |
| `scalia-caddy.service` | Quadlet, edge only | `/var/lib/scalia-exec/caddy/config.json` | `NET_BIND_SERVICE` only | Edge proxy. agent-exec writes its config and starts it on the first `caddy.reload`, then reloads it with `podman exec scalia-caddy caddy reload` |

## 4. First boot order

### Control VM (two of them, plus the witness)

1. `install.sh` writes the node's files from its bundle directory: `/etc/scalia/{migrate,panel,panel-proxy,patroni,zot,zot-proxy}.env`, the TLS files, the configs. Nothing secret is in `packaging/`.
2. The etcd member starts; it reports ready once two of the three members are up. The witness runs only etcd (T024).
3. `scalia-patroni.service` starts (T025): the first node to take the leader key bootstraps Postgres and runs `post-bootstrap.sh` (the panel's role and database); the other one copies it with `pg_basebackup` and streams. `scalia-pg-router.service` follows the primary.
4. Zot, its proxy, VictoriaLogs and VictoriaMetrics start (T026).
5. `scalia init` runs once, as root, on the first control node: the root CA, the agent CA, the KEK and the first admin. Its files are copied to the second node, and `install.sh` runs again on both.
6. `scalia-panel-migrate.service` runs the schema step through the router. It exits 0 when nothing is pending, so it is safe on every start, and retries while Postgres is still electing its primary.
7. `scalia-panel.service` starts. Its preflight checks the settings and the migrations again and refuses with a clear message if one is missing or wrong.
8. `scalia-panel-proxy.service` starts on `BIND_IP:8443`. It starts after the panel, but it does not wait for it to answer.

### App VM

1. `install.sh` installs and starts the units. `agent-exec` starts first (`Before=scalia-agent-net.service`) and creates `/run/scalia`. There is no saved state yet.
2. An operator issues a registration token (`vm.createRegistrationToken`, with the role and an expiry of at most 24 hours; see the [VM runbook](runbook-vm.md)) and passes it to `install.sh --token-file`, which writes it into `/etc/scalia/agent.env` as `SCALIA_REGISTRATION_TOKEN`. The unit reads that file.
3. `agent-net` starts, registers and writes `identity.json`. The token is single use. Remove the line from `/etc/scalia/agent.env` after registration, then restart `scalia-agent-net.service`.
4. The panel link connects once the agent presents its certificate. Until then the VM runs its last saved state, and a panel outage does not stop the apps (ADR-002).
