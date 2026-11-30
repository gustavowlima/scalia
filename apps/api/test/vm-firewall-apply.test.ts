import { expect, test } from "bun:test";
import { AgentOperationEvent } from "@scalia/contracts";
import { Effect, Layer, Schema } from "effect";
import { FirewallRows } from "@/deploy/firewall-rows";
import { applyLiveFirewalls, applyVmFirewall } from "@/deploy/vm-firewall";
import type { FirewallReplica, FirewallVm } from "@/network/vm-firewall";
import { recordingAgentHub } from "./support/agent-hub-fake";

const ENV = "11111111-2222-3333-4444-555555555555";
const replicas: ReadonlyArray<FirewallReplica> = [
  { vmId: "vm-1", envId: ENV, ip: "10.96.0.2", port: 8080, live: true },
];
const vms: ReadonlyArray<FirewallVm> = [
  { id: "vm-1", roles: ["worker"], wgIp: "10.200.0.2" },
  { id: "vm-edge", roles: ["edge"], wgIp: "10.200.0.9" },
];

const rows = (replicaRows: ReadonlyArray<FirewallReplica> = replicas) =>
  Layer.succeed(
    FirewallRows,
    FirewallRows.of({
      replicas: Effect.succeed(replicaRows),
      vms: Effect.succeed(vms),
      addresses: Effect.succeed([]),
    }),
  );

const run = (
  answer: Parameters<typeof recordingAgentHub>[0],
  replicaRows?: ReadonlyArray<FirewallReplica>,
) => {
  const hub = recordingAgentHub(answer);
  const effect = applyVmFirewall("vm-1").pipe(
    Effect.provide(Layer.mergeAll(hub.layer, rows(replicaRows))),
    Effect.exit,
  );
  return Effect.runPromise(effect).then((exit) => ({ exit, published: hub.published }));
};

const operations = (published: ReadonlyArray<unknown>) =>
  published.map((event) => Schema.decodeUnknownSync(AgentOperationEvent)(event).operation);

// FR-003: the VM's ruleset goes to the agent as one nftables.apply, with the edge set and the declared port.
test("the VM's ruleset is sent to the agent as one nftables.apply @vm-firewall-ruleset @FR-003", async () => {
  const { exit, published } = await run(() => ({ ok: true }));
  expect(exit._tag).toBe("Success");
  const sent = operations(published);
  expect(sent.map((op) => op.op)).toEqual(["nftables.apply"]);
  const ruleset = sent[0];
  if (ruleset?.op !== "nftables.apply") throw new Error("not an nftables.apply");
  expect(ruleset.ruleset).toContain("table inet scalia");
  expect(ruleset.ruleset).toContain("elements = { 10.200.0.9 }");
  expect(ruleset.ruleset).toContain("ip daddr @pair_");
});

// FR-006: a refusal is visible: the Conflict names the VM, the agent's cause and a fix.
test("a refused apply fails with the VM, the agent's cause and a fix @vm-firewall-ruleset @FR-006 @vm-firewall-ruleset @SC-004", async () => {
  const { exit } = await run(() => ({ ok: false, cause: "nft: syntax error at line 3" }));
  expect(exit._tag).toBe("Failure");
  const failure = exit._tag === "Failure" ? exit.cause.toString() : "";
  expect(failure).toContain("vm-1");
  expect(failure).toContain("nft: syntax error at line 3");
  expect(failure).toContain("Conflict");
});

// FR-005: an invalid declared port is refused before anything is sent to the VM.
test("an invalid declared port is refused before any ruleset is sent @vm-firewall-ruleset @FR-005", async () => {
  const bad: ReadonlyArray<FirewallReplica> = [
    { vmId: "vm-1", envId: ENV, ip: "10.96.0.2", port: 70000, live: true },
  ];
  const { exit, published } = await run(() => ({ ok: true }), bad);
  expect(exit._tag).toBe("Failure");
  expect(published.length).toBe(0);
  const failure = exit._tag === "Failure" ? exit.cause.toString() : "";
  expect(failure).toContain("invalid port");
});

// FR-004: an edge registration re-sends the ruleset of every VM with a live replica, once per VM, and skips stopped replicas.
test("the live VMs get one ruleset each, and a VM with only stopped replicas gets none @vm-firewall-ruleset @FR-004", async () => {
  const twoVms: ReadonlyArray<FirewallReplica> = [
    { vmId: "vm-1", envId: ENV, ip: "10.96.0.2", port: 8080, live: true },
    { vmId: "vm-1", envId: ENV, ip: "10.96.0.3", port: 8080, live: true },
    { vmId: "vm-2", envId: ENV, ip: "10.96.16.2", port: 8080, live: true },
    { vmId: "vm-3", envId: ENV, ip: "10.96.32.2", port: 8080, live: false },
  ];
  const hub = recordingAgentHub(() => ({ ok: true }));
  const withVms = Layer.succeed(
    FirewallRows,
    FirewallRows.of({
      replicas: Effect.succeed(twoVms),
      vms: Effect.succeed([...vms, { id: "vm-2", roles: ["worker"], wgIp: "10.200.0.4" }]),
      addresses: Effect.succeed([]),
    }),
  );
  await Effect.runPromise(
    applyLiveFirewalls.pipe(Effect.provide(Layer.mergeAll(hub.layer, withVms))),
  );
  const sent = operations(hub.published).map((op) =>
    op.op === "nftables.apply" ? op.ruleset : "",
  );
  expect(sent.length).toBe(2);
  expect(sent.some((ruleset) => ruleset.includes("10.96.0.2"))).toBe(true);
  expect(sent.some((ruleset) => ruleset.includes("10.96.16.2"))).toBe(true);
  expect(sent.some((ruleset) => ruleset.includes("10.96.32.2"))).toBe(false);
});
