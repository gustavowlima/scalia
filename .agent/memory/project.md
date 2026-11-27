# project
updated: 2026-11-27

## summary

Scalia is a self-hosted PaaS: deploy like Vercel or Railway (git push, Dockerfile, Compose), on the team's own VMs (PRD, Resumo).
It isolates projects for real (gVisor by default, microVM or dedicated VM by choice) and keeps VM patches and posture verifiable.
Users: product teams and agencies hosting their own and client apps, and platform teams running an internal PaaS (PRD, Para quem).
Main flow: the CLI and panel call the panel RPC (apps/api); the panel stores desired state and operations; each VM agent (apps/agent) connects outward, receives only closed-list operations, and converges locally (ADR-002, ADR-007).
Status: Phase 1 MVP in progress. Many modules are pure functions not yet wired to storage or RPC (see domain files).

## technical context

- Critical: secrets (envelope encryption, KEK kept out of the database), tenant isolation (IPAM, nftables), the closed agent operation list, digest-pinned images and signed images (ADR-008; the verifier exists in `apps/agent/src/exec/verify-image.ts` but nothing calls it yet), agent PKI with 24 h certificates (ADR-022).
- Constraints (PRD targets): typical deploy <= 60 s (RNF-20); panel first load <= 2 s on 4G (RNF-21); log stream 1,000 lines/s without locking the UI (RNF-22); 50 VMs and 1,000 replicas in phase 4 (RNF-24); managed Postgres RPO <= 5 min, RTO < 1 min with replica (RNF-12).
- External integrations: Better Auth (in code: apps/api/src/auth); evlog for audit and OTLP (apps/api/src/audit, apps/api/src/otel.ts); S3 for backups (port in apps/api/src/storage/connection.ts, ADR-030); external registries (ADR-035); Cloudflare (ADR-011, ADR-027; only a comment in packages/edge/src/caddy.ts so far); Zot registry (ADR-026; not in code yet).
- Architecture not obvious from code:
  - The panel is off the request path: apps keep running with the panel down (ADR-002, RNF-14).
  - The agent always opens the connection; the panel never sends commands (ADR-007, packages/contracts/src/agent.ts).
  - Replicas run under Podman with runsc (gVisor) (apps/agent/src/exec/quadlet.ts, ADR-020, ADR-021).
  - Replicas are not rootless; under runsc UserNS=auto is ignored, so the container runs as a non-root UID (quadlet.ts comment, ADR-020 spike).
  - No Docker Engine and no socket of any runtime on hosts (ADR-020); no socket reference in the code.
  - Deploy operation code is plain TypeScript without Effect, although ADR-003 says Effect everywhere (apps/api/src/deploy/operation.ts header). Not decided here.
