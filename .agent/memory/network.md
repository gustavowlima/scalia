# network
keywords: network, wireguard, nftables, ipam, subnet, firewall, mesh, dns
status: active
updated: 2026-11-27

## current

- Address plan in `apps/api/src/network/ipam.ts` (ADR-023): VMs use 10.200.0.0/16 (`vmWgIp`); replicas use 10.96.0.0/12. Each VM gets a /22 (`vmBlock`), each (project, environment) pair on it a /27 (`pairSubnet`). `replicaIp` hands out hosts .2 to .31.
- The nftables ruleset for a VM is `renderNftables` in `apps/api/src/network/policy.ts`, table `inet scalia`. Same-pair traffic is accepted before the private-range drops.
- The WireGuard config from `renderWireguardPeers` (`apps/api/src/network/wireguard.ts`) has no private key. The agent writes the key to tmpfs at apply time (file header).
- The agent applies these only through the closed operations `nftables.apply` and `wireguard.apply`, which check the table name and the Address and MTU lines (`apps/agent/src/exec/agent-exec.ts`).
- Agent side: `apps/agent/src/net/dns.ts` has the internal-name parser and resolver (`parseInternalName`, `resolve`), not wired.
- Not in code yet: creation of per-pair bridges on the VM (ADR-023 requires one per project and environment).

## avoid

- Do not let a container pick its own IP; addresses come from the plan (ADR-023).
- Do not put WireGuard private keys in config text or in the database.
- Do not move the same-pair accept below the private-range drops (`policy.ts` comment).
