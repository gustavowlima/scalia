# agent
keywords: agent, exec, reconcile, quadlet, operation, socket, runsc, redact
status: active
updated: 2026-11-27

## current

- Closed operation list (`OPERATION_NAMES` in `apps/agent/src/exec/agent-exec.ts`): `quadlet.apply`, `nftables.apply`, `wireguard.apply`, `caddy.reload`, `service.start`, `service.stop`. An unknown name is refused before any field is read.
- Each operation becomes an argv array (`planOperation`). Unit names must match a strict pattern. No shell string is built.
- Socket framing: one JSON request per line, at most 64 KiB (`MAX_LINE_BYTES`).
- Replica units (`renderReplicaUnit` in `apps/agent/src/exec/quadlet.ts`): image pinned by digest (tags refused), `PodmanArgs=--runtime=runsc`, `DropCapability=ALL`, `NoNewPrivileges`, `ReadOnly`, tmpfs `/tmp`, non-root `User`, `Restart=always`.
- Managed Postgres units (`apps/agent/src/exec/postgres.ts`) use `--runtime=crun`, the trusted level (ADR-014, ADR-029), and no `NoNewPrivileges` (AppArmor hangs Postgres with it).
- Log lines are redacted before they leave the host (`apps/agent/src/exec/redact.ts`): exact secret values, longest first, then token shapes.
- Boot recovery runs before the agent contacts the panel, from saved desired state (`apps/agent/src/reconcile/boot.ts`, `store.ts`).
- Image signature gate: `verifyImageSignature` in `apps/agent/src/exec/verify-image.ts` accepts only digest references and a key the organization trusts (ADR-008). Nothing calls it yet.
- Agent-side network code is in `apps/agent/src/net` (`dns.ts`, `registration.ts`, `renewal.ts`, `report.ts`, `sync.ts`), pure functions. Not wired either.
- Not wired yet: the agent entry point (`apps/agent/src/index.ts` is empty) and the agent RPC methods (`AgentRpc` in `packages/contracts/src/agent.ts` has none).

## avoid

- Do not add an operation that takes a shell string or a free-form command. A new operation needs a schema and a test (ADR-007).
- Do not run a replica from a tag; use the digest.
- Do not run replicas as root inside the container under runsc: UserNS=auto is ignored there (`quadlet.ts` comment, ADR-020 spike).
- Do not expose a Docker or Podman socket in units or on hosts (ADR-020).
