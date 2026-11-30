import { afterAll, expect, test } from "bun:test";
import { pairBridgeName } from "@/network/pair-bridge";
import { vmRuleset } from "@/network/vm-firewall";

// The mesh isolation of the panel-built ruleset on a real Linux kernel (spec vm-firewall-ruleset, SC-002): two VMs, three replicas of
// three projects, each VM a network namespace with its own nftables table. It needs root, `ip`, `nft` and `nc`, so it runs only in a
// test VM (the Magalu test VM) with SCALIA_VM_TESTS=1: `sudo env SCALIA_VM_TESTS=1 bun test test/vm-firewall-mesh.test.ts`.
//
//   VM A (fwm-a):  wg0 10.200.0.1 ── replica A1 (project A, declares 8080, also listens on 9999) and replica C1 (project C)
//   VM B (fwm-b):  wg0 10.200.0.3, the edge ── replica B1 (project B)
const enabled = process.env.SCALIA_VM_TESTS === "1";
const ENV_A = "11111111-1111-4111-8111-111111111111";
const ENV_B = "22222222-2222-4222-8222-222222222222";
const ENV_C = "33333333-3333-4333-8333-333333333333";
const A1 = "10.96.0.35";
const C1 = "10.96.1.35";
const B1 = "10.96.2.35";
const NAMESPACES = ["fwm-a", "fwm-b", "fwm-a1", "fwm-c1", "fwm-b1"];

const sh = async (command: string): Promise<{ code: number; text: string }> => {
  const out = await Bun.$`sh -c ${command}`.nothrow().quiet();
  return { code: out.exitCode, text: `${out.stdout}${out.stderr}`.trim() };
};
const must = async (command: string): Promise<void> => {
  const out = await sh(command);
  if (out.code !== 0) throw new Error(`${command}\n${out.text}`);
};
// `nc -z` from a namespace: 0 when the port answers, nonzero when the packet is dropped (the timeout) or refused.
const reaches = async (from: string, address: string, port: number): Promise<boolean> =>
  (await sh(`ip netns exec ${from} nc -z -w 2 ${address} ${port}`)).code === 0;

// A replica: a namespace on the VM's bridge for its project, with the bridge's address as its gateway.
const replica = async (vm: string, name: string, envId: string, ip: string, listen: number[]) => {
  const bridge = pairBridgeName(envId);
  const gateway = ip.replace(/\.\d+$/, ".1");
  const side = `v${name.slice(-2)}`;
  await must(`ip netns add ${name}`);
  await must(`ip link add ${side}h type veth peer name ${side}c`);
  await must(`ip link set ${side}c netns ${name}`);
  await must(`ip link set ${side}h netns ${vm}`);
  await must(`ip -n ${vm} link add ${bridge} type bridge`);
  await must(`ip -n ${vm} addr add ${gateway}/24 dev ${bridge}`);
  await must(`ip -n ${vm} link set ${bridge} up`);
  await must(`ip -n ${vm} link set ${side}h master ${bridge} up`);
  await must(`ip -n ${name} link set lo up`);
  await must(`ip -n ${name} addr add ${ip}/24 dev ${side}c`);
  await must(`ip -n ${name} link set ${side}c up`);
  await must(`ip -n ${name} route add default via ${gateway}`);
  for (const port of listen)
    await must(`ip netns exec ${name} sh -c 'nc -lk ${port} >/dev/null 2>&1 &'`);
};

const teardown = async () => {
  for (const name of NAMESPACES) {
    await sh(`ip netns pids ${name} | xargs -r kill`);
    await sh(`ip netns del ${name}`);
  }
};

afterAll(async () => {
  if (enabled) await teardown();
});

test.skipIf(!enabled)(
  "a replica of another project reaches no declared port, and the edge reaches the declared port and no other (@vm-firewall-ruleset @SC-002)",
  async () => {
    await teardown();
    await must("ip netns add fwm-a && ip netns add fwm-b");
    // The mesh: wg0 on each VM, joined by a veth, standing in for the WireGuard tunnel (the rules match only the interface name).
    await must("ip link add wg0 type veth peer name wg1");
    await must("ip link set wg0 netns fwm-a && ip link set wg1 netns fwm-b");
    await must("ip -n fwm-b link set wg1 name wg0");
    await must("ip -n fwm-a addr add 10.200.0.1/16 dev wg0 && ip -n fwm-a link set wg0 up");
    await must("ip -n fwm-b addr add 10.200.0.3/16 dev wg0 && ip -n fwm-b link set wg0 up");
    for (const vm of ["fwm-a", "fwm-b"]) {
      await must(`ip -n ${vm} link set lo up`);
      await must(`ip netns exec ${vm} sysctl -qw net.ipv4.ip_forward=1`);
    }
    await replica("fwm-a", "fwm-a1", ENV_A, A1, [8080, 9999]);
    await replica("fwm-a", "fwm-c1", ENV_C, C1, [8080]);
    await replica("fwm-b", "fwm-b1", ENV_B, B1, [8080]);
    await must(`ip -n fwm-a route add 10.96.2.0/24 via 10.200.0.3`);
    await must(`ip -n fwm-b route add 10.96.0.0/16 via 10.200.0.1`);

    // The control: with no ruleset the topology works, so a blocked probe below is the ruleset's doing.
    expect(await reaches("fwm-b", A1, 8080)).toBe(true);
    expect(await reaches("fwm-b1", A1, 8080)).toBe(true);
    expect(await reaches("fwm-c1", A1, 8080)).toBe(true);

    const vms = [
      { id: "vm-a", roles: ["worker"], wgIp: "10.200.0.1" },
      { id: "vm-b", roles: ["edge"], wgIp: "10.200.0.3" },
    ];
    const replicas = [
      { vmId: "vm-a", envId: ENV_A, ip: A1, port: 8080, live: true },
      { vmId: "vm-a", envId: ENV_C, ip: C1, port: 8080, live: true },
      { vmId: "vm-b", envId: ENV_B, ip: B1, port: 8080, live: true },
    ];
    for (const [vm, ns] of [
      ["vm-a", "fwm-a"],
      ["vm-b", "fwm-b"],
    ] as const) {
      const ruleset = vmRuleset(vm, replicas, vms);
      if (!ruleset.ok) throw new Error(ruleset.cause);
      // As the agent loads it (apps/agent/src/exec/nftables.ts): `add table` first, so the panel's `delete table` is valid on a new VM.
      await Bun.write(`/tmp/${ns}.nft`, `add table inet scalia\n${ruleset.value}`);
      await must(`ip netns exec ${ns} nft -f /tmp/${ns}.nft`);
    }

    expect(await reaches("fwm-b", A1, 8080)).toBe(true); // the edge, the declared port
    expect(await reaches("fwm-b", A1, 9999)).toBe(false); // the edge, a port nobody declared
    expect(await reaches("fwm-b1", A1, 8080)).toBe(false); // a replica of another project, on the other VM
    expect(await reaches("fwm-c1", A1, 8080)).toBe(false); // a replica of another project, on the same VM
    expect(await reaches("fwm-a1", C1, 8080)).toBe(false); // and the other way round
  },
  120_000,
);
