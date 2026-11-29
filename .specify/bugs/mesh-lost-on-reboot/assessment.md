# Bug Assessment: a VM rebooted with the panel off leaves the mesh

- **Slug**: mesh-lost-on-reboot
- **Created**: 2026-11-29
- **Source**: pasted text (OrbStack multi-machine validation, panel off + reboot)
- **Verdict**: valid
- **Severity**: critical

## Report (verbatim or summarized)

With the panel and its proxy stopped, w1 then w2 were rebooted. Each came back with its replica running, but without
`wg0`. After w1's reboot, w2 still served (one timeout in 209 requests); after w2's too, the edge answered 503 to every
request: it reaches replicas over the mesh, and neither worker had it.

## Symptom

The mesh is applied by `wireguard.apply` (apps/agent/src/exec/wireguard.ts): the interface, its peers and its routes live
only in the kernel. The image's `scalia-wireguard.service` runs `wg-quick up /run/scalia/wg.conf` only when that file exists
(ConditionPathExists), and the apply removes it right after use (it holds the private key, on tmpfs). So nothing brings the
mesh back at boot until the panel sends wireguard.apply again. Expected (spec 001, T089): a VM keeps serving through a reboot
with the panel off.

## Reproduction

1. A cluster with an edge and workers in the mesh; stop the panel.
2. Reboot a worker: `ip link show wg0` → does not exist; the edge cannot reach the worker's replicas.

## Suspected Code Paths

- `apps/agent/src/exec/wireguard.ts` — nothing persists the config.
- `images/bootc/app/config/systemd/scalia-wireguard.service` — its condition is never true at boot.

## Root Cause Hypothesis

The interface was treated as applied state, but it is runtime state; nftables had the same bug (nftables-lost-on-reboot) and
was fixed by keeping the ruleset on disk. Confidence: high.

## Proposed Remediation

**Preferred**: the apply seals the panel's config (no private key in it) in the vault as `wireguard-config`; agent-exec
re-applies it through the normal operation path when it starts (it opens the key itself). Remove the dead
`scalia-wireguard.service` and its enable line.

**Alternatives**: a plain file in /var/lib/scalia-exec, as nftables does. The vault keeps peers and endpoints encrypted at
rest, and an existing test pins the apply's written files.

**Files likely to change**: `apps/agent/src/exec/wireguard.ts`, `apps/agent/src/exec/agent-exec.ts`,
`apps/agent/src/exec-main.ts`, `images/bootc/app/Containerfile`, the unit file, `docs/operations/processes.md`,
`apps/agent/test/wireguard.test.ts`.

**Tests to add**: an apply seals the config; a fresh host with the sealed copies re-applies it at start; a VM never sent a
config runs nothing.

## Risks & Considerations

- A refused re-apply is logged; agent-exec serves anyway, and the panel's next wireguard.apply repairs the mesh.
- The re-apply runs before the socket is served, so agent-net's first operations wait for it (a few commands).
