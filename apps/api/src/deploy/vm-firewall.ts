// Sends a VM's firewall ruleset (spec vm-firewall-ruleset, FR-003 to FR-007). The ruleset is rendered from the database rows
// (deploy/firewall-rows.ts) by network/vm-firewall.ts; the agent applies it in one nft transaction, so a refusal leaves the
// table the agent had. A refusal is a Conflict with the VM, the cause and a fix; nothing is sent when the ruleset is invalid.
import { Conflict } from "@scalia/contracts";
import { Effect } from "effect";
import { AgentHub } from "@/agent/hub";
import { makeAgentTransport } from "@/agent/transport";
import { FirewallRows } from "@/deploy/firewall-rows";
import { addressSetsFor, hostingVms } from "@/network/address-sets";
import { vmRuleset } from "@/network/vm-firewall";

export const applyVmFirewall = (
  vmId: string,
): Effect.Effect<void, Conflict, FirewallRows | AgentHub> =>
  Effect.gen(function* () {
    const rows = yield* FirewallRows;
    const replicas = yield* rows.replicas;
    const vms = yield* rows.vms;
    const ruleset = vmRuleset(vmId, replicas, vms);
    if (!ruleset.ok)
      return yield* Effect.fail(new Conflict({ cause: ruleset.cause, fix: ruleset.fix }));
    const send = yield* makeAgentTransport(vmId);
    const answer = yield* send({ op: "nftables.apply", ruleset: ruleset.value });
    if (!answer.ok)
      return yield* Effect.fail(
        new Conflict({
          cause: `nftables.apply of VM ${vmId} was refused: ${answer.cause}`,
          fix: "Check the firewall of the VM named above; its previous table is still in place. Then deploy or register again",
        }),
      );
  });

// Re-applies the ruleset of every VM that holds a live replica: an edge registered, so every ruleset that names the edges
// must name it (FR-004). The first refusal is returned after the others, as in applyVmFirewalls.
export const applyLiveFirewalls: Effect.Effect<void, Conflict, FirewallRows | AgentHub> =
  Effect.gen(function* () {
    const rows = yield* FirewallRows;
    const replicas = yield* rows.replicas;
    yield* applyVmFirewalls(replicas.flatMap((replica) => (replica.live ? [replica.vmId] : [])));
  });

// Applies the ruleset of each VM in turn. A refusal does not stop the others; the first refusal is returned after them all, so
// each VM that could be updated is updated and the failing one is named.
export const applyVmFirewalls = (
  vmIds: ReadonlyArray<string>,
): Effect.Effect<void, Conflict, FirewallRows | AgentHub> =>
  Effect.gen(function* () {
    let first: Conflict | undefined;
    for (const vmId of new Set(vmIds)) {
      const outcome = yield* applyVmFirewall(vmId).pipe(
        Effect.match({ onFailure: (error) => error, onSuccess: () => undefined }),
      );
      if (outcome !== undefined && first === undefined) first = outcome;
    }
    if (first !== undefined) return yield* Effect.fail(first);
  });

// Publishes the internal DNS sets (T051) to every VM that hosts a live replica, and to `alsoVms` (VMs that just lost their
// last replica of an environment, so their old set is replaced). A ponytail: every VM gets its sets on each change, which is
// fine at the scale of one panel; publish only the VMs of the changed environment when the fleet grows.
export const publishAddressSets = (
  alsoVms: ReadonlyArray<string> = [],
): Effect.Effect<void, never, FirewallRows | AgentHub> =>
  Effect.gen(function* () {
    const rows = yield* FirewallRows;
    const hub = yield* AgentHub;
    const addresses = yield* rows.addresses;
    const vmIds = new Set([...hostingVms(addresses), ...alsoVms]);
    for (const vmId of vmIds)
      yield* hub.publish(vmId, { kind: "address-sets", sets: addressSetsFor(vmId, addresses) });
  });
