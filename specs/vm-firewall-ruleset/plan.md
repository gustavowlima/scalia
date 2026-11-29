# Plan: Firewall por VM aplicado pelo painel

Spec: [spec.md](./spec.md) (Approved, 2026-11-29). Tasks: [tasks.md](./tasks.md).

## Interfaces

| Kind | Name / route | Frame or contract | Auth (who may use it) | FRs |
|---|---|---|---|---|
| agent operation | `nftables.apply` | existing contract, `packages/contracts/src/agent-operations.ts` (ruleset pattern accepts the renderer's `delete table` header) | panel to its own agent, via `makeAgentTransport` | FR-003, FR-006, FR-007 |
| store field | `VmRecord.wgIp` | new optional field; column `vm.wg_ip` already exists in `apps/api/src/db/schema.ts` and its migration | panel internal | FR-008, FR-009 |

No screen, RPC procedure or HTTP route changes.

## Modules

| Module | Reuse / new | Path | Notes (method used, or why nothing existing fits) |
|---|---|---|---|
| `renderNftables` | reuse | `apps/api/src/network/policy.ts` | renders the ruleset; already fixed for edge-only ingress |
| `pairBridgeName` | reuse | `apps/api/src/network/pair-bridge.ts` | bridge name per environment, same as `bridge.apply` |
| `vmRuleset` | new | `apps/api/src/network/vm-firewall.ts` | pure: replica facts of one VM and the VM facts of the mesh become `PairSet`s and edge addresses; wraps `renderNftables` in a `Result` |
| `nextVmWgIp` | new | `apps/api/src/network/ipam.ts` | pure: first free VM index from the held addresses, through `vmWgIp`; nothing computes VM addresses today |
| `FirewallRows` port and Postgres layer | new | `apps/api/src/deploy/firewall-rows.ts` | reads replicas of a VM (placed or running, with the service port and environment) and the VMs with edge role and wgIp; `replica-rows.ts` is the pattern |
| `applyVmFirewall` | new | `apps/api/src/deploy/vm-firewall.ts` | Effect: reads the rows, renders, sends `nftables.apply` through `makeAgentTransport`; a refusal is a `Conflict` with cause and fix |
| `createReplica` | change | `apps/api/src/deploy/replica-start.ts` | calls `applyVmFirewall` after `bridge.apply`, so the pair exists in the ruleset before its unit starts |
| superseded stop, rollback | change | `apps/api/src/deploy/replica-start.ts` | call `applyVmFirewall` after a replica is stopped; a refusal is a warning on the superseded path (as its stop is) and a failure on rollback |
| VM registration | change | `apps/api/src/agent/register.ts` | assigns `wgIp` with `nextVmWgIp`; an edge registration re-applies the ruleset of every VM with a live replica |
| `VmRecord.wgIp`, `vms.put` | change | `apps/api/src/rpc/store.ts`, `apps/api/src/rpc/pg-store.ts` | new optional field, written by both stores |

## Decisions

1. **Order in createReplica**: the ruleset is sent right after `bridge.apply` and before `image.pull` and `quadlet.apply`. The replica's pair must be in the ruleset before its unit starts, or the forward chain (policy drop) drops its traffic. Consequence: the operation-order expectations in `apps/api/test/deploy-replicas.test.ts` gain `nftables.apply`. This is a behavior change of the feature, not a weakened test.
2. **Pair set name** is `pair_<envId without dashes>` (32 hex after the prefix, within the 48-character limit of `SET_NAME`). Bridge is `pairBridgeName(envId)`, so the ruleset and `bridge.apply` name the same device.
3. **Declared ports** of a pair are the union of the service ports of its environment's replicas on that VM. Ports stay tied to replicas placed with them (spec 003 FR-011: new values apply to new replicas).
4. **Live replicas** are those with status `placed` or `running`. A stopped replica leaves the ruleset on the next apply.
5. **Edges** are VMs whose roles include `edge` and that have a recorded `wgIp`. A VM with no edge gets no declared port opened to the mesh (renderer behavior, FR-002).
6. **VM address**: the first free index in `1..65534` among the VMs' recorded addresses, through `vmWgIp`. Two registrations that race can take the same index; the same risk exists for replica blocks and is accepted for now (recorded in `docs/debt.md` by the task that lands it).
7. **Failure visibility**: a refused apply in createReplica refuses the placement with its cause (like `bridge.apply`); the operation shows it. Failed applies on stop paths follow the stop paths' existing warning and failure rules.
8. **No half-applied table**: the agent applies a ruleset in one `nft -f` transaction (its header deletes and re-declares the table). The panel does not send partial rulesets.

## Structure

```
apps/api/src/network/vm-firewall.ts        new   pure ruleset input from replica and VM facts
apps/api/src/network/ipam.ts               change nextVmWgIp
apps/api/src/deploy/firewall-rows.ts       new   FirewallRows port + Postgres layer
apps/api/src/deploy/vm-firewall.ts         new   applyVmFirewall
apps/api/src/deploy/replica-start.ts       change createReplica, stop paths
apps/api/src/agent/register.ts             change wgIp, edge re-apply
apps/api/src/rpc/store.ts                  change VmRecord.wgIp
apps/api/src/rpc/pg-store.ts               change vms.put writes wg_ip
apps/api/test/vm-firewall.test.ts          new   pure builder (FR-001, FR-002, FR-009)
apps/api/test/vm-firewall-apply.test.ts    new   applyVmFirewall with fakes (FR-003, FR-006, FR-007)
apps/api/test/vm-address.test.ts           new   nextVmWgIp (FR-008)
apps/api/test/deploy-replicas.test.ts      change ruleset in the operation order; new tests for stop paths (FR-004)
apps/api/test/agent-register.test.ts       change wgIp recorded; edge re-apply (FR-004, FR-008)
```

## Risks

- **The mesh is not wired**: `renderWireguardPeers` is not called, so VMs do not bring up `wg0` from the panel. Edge addresses are recorded and used by the ruleset, but edges do not reach replicas over the tunnel until that is wired. Declared dependency (spec Assumptions).
- **Address race** at registration (decision 6).
- **Test expectations**: the operation order in `deploy-replicas.test.ts` changes on purpose (decision 1). Listed in the tasks and in the final report.
- **Registration dependencies**: the edge re-apply needs `AgentHub` in the registration route. If the route cannot take it without a wider change, the re-apply moves to the next placement and the gap is recorded in `docs/debt.md`.
