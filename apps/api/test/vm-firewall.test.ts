import { expect, test } from "bun:test";
import { pairBridgeName } from "@/network/pair-bridge";
import { type FirewallReplica, type FirewallVm, vmRuleset } from "@/network/vm-firewall";

const ENV_A = "11111111-2222-3333-4444-555555555555";
const ENV_B = "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee";
const VM_1 = "vm-1";
const VM_2 = "vm-2";
const EDGE = "vm-edge";

const replica = (over: Partial<FirewallReplica>): FirewallReplica => ({
  vmId: VM_1,
  envId: ENV_A,
  ip: "10.96.0.2",
  port: 8080,
  live: true,
  ...over,
});

const vms: ReadonlyArray<FirewallVm> = [
  { id: VM_1, roles: ["worker"], wgIp: "10.200.0.2" },
  { id: VM_2, roles: ["worker"], wgIp: "10.200.0.3" },
  { id: EDGE, roles: ["edge"], wgIp: "10.200.0.9" },
];

const text = (result: ReturnType<typeof vmRuleset>): string => {
  if (!result.ok) throw new Error(`refused: ${result.cause}`);
  return result.value;
};

// FR-001: one pair per environment on the VM, its bridge, its replica addresses and its declared ports.
test("the ruleset of a VM has one pair per environment, with its bridge, addresses and declared ports @vm-firewall-ruleset @FR-001", () => {
  const out = text(
    vmRuleset(
      VM_1,
      [
        replica({ ip: "10.96.0.2", port: 8080 }),
        replica({ ip: "10.96.0.3", port: 9000 }),
        replica({ envId: ENV_B, ip: "10.96.32.2", port: 7000 }),
      ],
      vms,
    ),
  );
  const setA = `pair_${ENV_A.replace(/-/g, "")}`;
  const setB = `pair_${ENV_B.replace(/-/g, "")}`;
  expect(out).toContain(`set ${setA} {`);
  expect(out).toContain(`set ${setB} {`);
  expect(out).toContain("elements = { 10.96.0.2, 10.96.0.3 }");
  expect(out).toContain(`iifname "${pairBridgeName(ENV_A)}" ip saddr != @${setA} drop`);
  expect(out).toContain(`iifname "${pairBridgeName(ENV_B)}" ip saddr != @${setB} drop`);
  // Two ports of one pair are listed together; the other pair's port is its own rule.
  expect(out).toContain(`ip daddr @${setA} tcp dport { 8080, 9000 } accept`);
  expect(out).toContain(`ip daddr @${setB} tcp dport 7000 accept`);
});

// FR-004: a stopped replica is no longer in the ruleset; the next apply drops it.
test("a stopped replica leaves the ruleset @vm-firewall-ruleset @FR-004", () => {
  const out = text(vmRuleset(VM_1, [replica({ ip: "10.96.0.2", live: false })], vms));
  expect(out).not.toContain("10.96.0.2");
});

// FR-001: a replica on another VM is not in this VM's ruleset.
test("replicas on other VMs are not in this VM's ruleset", () => {
  const out = text(vmRuleset(VM_1, [replica({ vmId: VM_2, ip: "10.96.16.2" })], vms));
  expect(out).not.toContain("10.96.16.2");
});

// FR-009: the edges are the wgIp of the edge VMs only, never of a worker.
test("the edge set holds the wgIp of the edge VMs, and nothing else @vm-firewall-ruleset @FR-009 @vm-firewall-ruleset @SC-001", () => {
  const out = text(vmRuleset(VM_1, [replica({})], vms));
  expect(out).toContain("set edges {");
  expect(out).toContain("elements = { 10.200.0.9 }");
  expect(out).not.toContain("10.200.0.2,");
});

// FR-002: a VM with no edge listed opens no declared port to the mesh.
test("a VM with no edge in the mesh opens no declared port @vm-firewall-ruleset @FR-002 @vm-firewall-ruleset @SC-001", () => {
  const withoutEdge = vms.filter((vm) => vm.id !== EDGE);
  const out = text(vmRuleset(VM_1, [replica({})], withoutEdge));
  expect(out).not.toContain("tcp dport");
  expect(out).not.toContain("set edges");
});

// FR-001: a VM with no replicas renders the chain with its defaults and no pair.
test("a VM with no live replicas renders the default chain", () => {
  const out = text(vmRuleset(VM_1, [], vms));
  expect(out).toContain("policy drop;");
  expect(out).not.toContain("tcp dport");
});
