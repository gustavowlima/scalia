# Feature Specification: the control plane installs on any Linux host

**Feature Branch**: `feat/foundation-mvp`
**Created**: 2026-11-29
**Status**: Approved (developer's standing instruction to proceed with the recommended options, 2026-11-29: "Prossiga até tudo estar 100%")
**Input**: tasks T023 to T026. After spec os-agnostic-hosts there is no control image: the units and configs are in
`packaging/control/`, but nothing installs them, issues the certificates the control services need, or brings up the etcd and
Patroni cluster. Today the only control plane is a hand-made single node (scalia-ctl).

## Decisions

- Two control nodes and one witness (ADR-029). Each control node runs etcd, Postgres under Patroni, the panel (with its migrate
  step), the panel's TLS proxy, Zot with its mTLS proxy, VictoriaLogs and VictoriaMetrics. The witness runs etcd only.
- Postgres, Patroni and etcd come from the distribution's packages (stateful, with their own units). The proxies (our Caddy
  2.11.9 image, `images/caddy`), Zot and Victoria run as Podman Quadlet services from images by digest: no binary is downloaded
  by hand, and the Caddy version is the one `caddy-version.md` checked.
- The panel, its migrate step and the `scalia` CLI are binaries on the host, built by `packaging/control/build-panel.sh`.
- No WireGuard between control nodes: etcd, Patroni and Postgres already authenticate and encrypt between nodes with TLS. Each
  node takes the address it listens on (`--bind-ip`) and the network of its peers (`--peer-cidr`, for `pg_hba`).
- One bundle per cluster, made once on the operator's machine by `packaging/control/bundle.sh`: a control CA (separate from the
  agent CA that `scalia init` makes), each node's certificates (etcd peer and server, etcd client for Patroni, Patroni REST,
  Postgres server), the panel proxy and Zot proxy server certificates, a `ci-push` client certificate for Zot, and the shared
  passwords. The CA key stays in the bundle on the operator's machine; each node gets only its own directory.
- `scalia init` runs once on the first control node after the database is up (it creates the agent CA, the KEK and the first
  admin). The panel and its proxy start only once those files exist; the operator copies the agent CA files and the KEK to the
  second node, as `install.md` already says.

## User Scenarios & Testing

### User Story 1 - An operator installs a highly available control plane on three Linux VMs (Priority: P1)

**Acceptance Scenarios**:

1. **Given** three fresh VMs with the host tools, **When** the operator makes the bundle and runs `install.sh` on each node with
   its directory, **Then** etcd forms a three-member cluster, Patroni elects one Postgres primary and streams to the other node,
   and Zot and Victoria run.
2. **Given** the database is up, **When** the operator runs `scalia init` on the first node and copies its files to the second,
   **Then** the panel and its proxy run on both nodes, and an agent registers through either proxy.
3. **Given** a host missing a tool, **Then** `install.sh --check` names it and changes nothing.
4. **Given** the primary control node stops, **Then** Patroni promotes the other node and the panel there keeps serving.

## Requirements

- **FR-001**: `bundle.sh` MUST make, from the node names and addresses, the panel and Zot host names, one directory per node
  holding only that node's certificates, keys and the shared passwords, files mode 0600; it MUST refuse to write into an
  existing bundle.
- **FR-002**: `install.sh --check` MUST name every missing host tool and change nothing.
- **FR-003**: `install.sh --role control|witness --node-dir <dir> --bind-ip <ip> --peer-cidr <cidr>` MUST install users,
  directories, certificates, configs, environment files and units for its role, and start etcd (and on a control node Patroni,
  Zot, Victoria). It MUST start the panel and its proxy only when the KEK and the agent CA files exist.
- **FR-004**: The installer MUST be safe to run again: it keeps the etcd and Postgres data and the panel's files.
- **FR-005**: The Postgres binary directory MUST be found on the host (the distribution's layout), not fixed in the config.

## Success Criteria

- **SC-001**: On three fresh OrbStack machines, the control plane comes up from the bundle and `install.sh` alone, an agent
  registers through it, and a stop of the primary node moves Postgres to the other node with the panel still answering.

## Out of Scope

- Installing the host tools; restoring a cluster from a backup; Zot's S3 storage settings beyond the values the operator passes;
  adding a third control node.
