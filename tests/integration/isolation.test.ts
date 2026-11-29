import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { asResult, onHost, runCommand, runOperation } from "../../apps/agent/src/exec/agent-exec";
import { type PairSet, renderNftables } from "../../apps/api/src/network/policy";

// The isolation matrix (T053, ADR-023) on the real kernel: source x destination, for a replica of project A, a replica
// of project B, and a VM on the mesh. The ruleset is rendered by apps/api/src/network/policy.ts and applied by the agent's
// own nftables.apply; the bridges are made by bridge.apply. Each replica is a network namespace on its project's bridge,
// the VM's mesh interface is a veth named wg0 (the policy keys on that name), and a TCP connect from the source tells
// whether the forward path let the packet through. Runs only inside a Linux VM as root, with SCALIA_VM_TESTS=1.
const enabled = process.env.SCALIA_VM_TESTS === "1";

const PORT = 5432;
const RUN_DIR = "/run/scalia/isolation";
const BRIDGE_A = "scalia-15010a01";
const BRIDGE_B = "scalia-15010b01";
const GATEWAY_A = "10.96.1.1";
const GATEWAY_B = "10.96.2.1";
const NS = {
  a1: "iso-a1",
  a2: "iso-a2",
  b1: "iso-b1",
  b2: "iso-b2",
  vm: "iso-vm",
  vm2: "iso-vm2",
  inet: "iso-inet",
} as const;
const ADDR = {
  a1: "10.96.1.10",
  a2: "10.96.1.11",
  b1: "10.96.2.10",
  b2: "10.96.2.11",
  vm: "10.200.8.9",
  // Another VM on the mesh: a second address in the VM namespace, so VM-to-VM traffic goes out wg0 and back in.
  vmPeer: "10.200.12.9",
  metadata: "169.254.169.254",
  internet: "198.51.100.7",
} as const;

const PAIRS: ReadonlyArray<PairSet> = [
  { name: "pair_a", bridge: BRIDGE_A, addresses: [ADDR.a1, ADDR.a2], ingress: [PORT] },
  { name: "pair_b", bridge: BRIDGE_B, addresses: [ADDR.b1, ADDR.b2] },
];

// A listener on the destination port, so an allowed connect is answered (open) and a denied one times out.
const LISTENER = `import socket
s = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
s.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
s.bind(("0.0.0.0", ${PORT}))
s.listen(128)
while True:
    c, _ = s.accept()
    c.close()
`;

// One connect attempt, printed as one word: open, refused (the packet arrived and was reset), or timeout (dropped).
const PROBE = `import socket, sys
s = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
s.settimeout(2)
try:
    s.connect((sys.argv[1], int(sys.argv[2])))
    print("open")
except socket.timeout:
    print("timeout")
except ConnectionRefusedError:
    print("refused")
except OSError as e:
    print("error: %s" % e)
`;

const run = async (args: ReadonlyArray<string>): Promise<string> => {
  const result = await onHost(runCommand([...args]));
  if (result.exitCode !== 0)
    throw new Error(`${args.join(" ")} exited ${result.exitCode}: ${result.output}`);
  return result.output;
};

// Cleanup runs whatever happened before it: a missing object is not an error here.
const tryRun = (args: ReadonlyArray<string>) => onHost(runCommand([...args]));

// Stops whatever still runs in a namespace (a listener the spawn did not reap), then deletes the namespace.
const removeNamespace = async (ns: string): Promise<void> => {
  const pids = (await tryRun(["ip", "netns", "pids", ns])).output.split(/\s+/).filter(Boolean);
  if (pids.length > 0) await tryRun(["kill", ...pids]);
  await tryRun(["ip", "netns", "del", ns]);
};

const applyOperation = async (op: Parameters<typeof runOperation>[0]): Promise<void> => {
  const reply = await onHost(asResult(runOperation(op)));
  if (!reply.ok) throw new Error(`${op.op} refused: ${reply.error.cause}. Fix: ${reply.error.fix}`);
};

// bridge.apply makes a Podman network, and Podman creates its bridge device when the first container joins it. The replicas
// here are namespaces, not containers, so the device is made as Podman would make it: a bridge holding the gateway address.
const ensureBridge = async (name: string, gateway: string) => {
  if ((await tryRun(["ip", "link", "show", name])).exitCode !== 0) {
    await run(["ip", "link", "add", name, "type", "bridge"]);
    await run(["ip", "addr", "add", `${gateway}/24`, "dev", name]);
  }
  await run(["ip", "link", "set", name, "up"]);
};

// A replica namespace on a bridge: a veth whose host end joins the bridge, and a default route to the bridge address.
const replica = async (ns: string, bridge: string, address: string, gateway: string) => {
  const host = `h${ns.slice(-2)}`;
  await run(["ip", "netns", "add", ns]);
  await run(["ip", "link", "add", host, "type", "veth", "peer", "name", "eth0", "netns", ns]);
  await run(["ip", "link", "set", host, "master", bridge, "up"]);
  await run(["ip", "-n", ns, "addr", "add", `${address}/24`, "dev", "eth0"]);
  await run(["ip", "-n", ns, "link", "set", "eth0", "up"]);
  await run(["ip", "-n", ns, "route", "add", "default", "via", gateway]);
};

const writeHelpers = async () => {
  await run(["mkdir", "-p", RUN_DIR]);
  await Bun.write(`${RUN_DIR}/listen.py`, LISTENER);
  await Bun.write(`${RUN_DIR}/probe.py`, PROBE);
};

const listeners: Array<ReturnType<typeof Bun.spawn>> = [];
const startListener = (ns: string) => {
  listeners.push(
    Bun.spawn(["ip", "netns", "exec", ns, "python3", "-I", "-u", `${RUN_DIR}/listen.py`], {
      stdout: "ignore",
      stderr: "ignore",
    }),
  );
};

// The cells: rows are the sources, columns the destinations. A replica's own project is "same environment" on its
// own column, and "another project" on the other one; the VM reaches the edge port of pair A only (ingress declared).
// The VM row's "another VM" cell leaves through wg1 (see beforeAll), so it is a forwarded packet, not a local one.
const SOURCES = [
  { name: "replica, project A", ns: NS.a1 },
  { name: "replica, project B", ns: NS.b1 },
  { name: "VM on the mesh", ns: NS.vm },
] as const;
const DESTINATIONS = [
  { name: "replica A2 (project A)", ip: ADDR.a2 },
  { name: "replica B2 (project B)", ip: ADDR.b2 },
  { name: "VM 10.200.12.9", ip: ADDR.vmPeer },
  { name: "metadata 169.254.169.254", ip: ADDR.metadata },
  { name: "internet 198.51.100.7", ip: ADDR.internet },
] as const;
const EXPECTED: Record<string, "allowed" | "denied"> = {
  // source A1
  "0,0": "allowed", // same environment: same pair
  "0,1": "denied", // another project
  "0,2": "denied", // VM: the private range drop
  "0,3": "denied", // metadata address
  "0,4": "allowed", // public internet egress
  // source B1
  "1,0": "denied",
  "1,1": "allowed", // same environment: same pair
  "1,2": "denied",
  "1,3": "denied",
  "1,4": "allowed",
  // the VM (10.200.8.9) over wg0
  "2,0": "allowed", // pair A declares port 5432 as ingress
  "2,1": "denied", // pair B declares no ingress
  "2,2": "denied", // another VM: out through wg0 and back in, the private-range drop
  "2,3": "denied",
  "2,4": "allowed",
};

const matrix: Map<string, string> = new Map();

const probe = async (from: string, ip: string): Promise<string> => {
  const output = await run([
    "ip",
    "netns",
    "exec",
    from,
    "python3",
    "-I",
    `${RUN_DIR}/probe.py`,
    ip,
    String(PORT),
  ]);
  return output.trim().split("\n").pop() ?? "";
};

const verdictOf = (word: string): string => {
  if (word === "open" || word === "refused") return "allowed";
  if (word === "timeout") return "denied";
  return `error (${word})`;
};

describe.skipIf(!enabled)("isolation matrix on a real kernel", () => {
  beforeAll(async () => {
    // The mesh interface name is taken by the real WireGuard device of other suites; the matrix uses a veth of that name.
    await tryRun(["ip", "link", "del", "wg0"]);
    for (const ns of Object.values(NS)) await removeNamespace(ns);
    await tryRun(["ip", "link", "del", BRIDGE_A]);
    await tryRun(["ip", "link", "del", BRIDGE_B]);
    await tryRun(["nft", "delete", "table", "inet", "scalia"]);
    await run(["sysctl", "-w", "net.ipv4.ip_forward=1"]);
    await writeHelpers();

    // The bridges and the policy, through the agent's own operations.
    await applyOperation({
      op: "bridge.apply",
      name: BRIDGE_A,
      address: `${GATEWAY_A}/24`,
      mtu: 1380,
    });
    await applyOperation({
      op: "bridge.apply",
      name: BRIDGE_B,
      address: `${GATEWAY_B}/24`,
      mtu: 1380,
    });
    // The VM on the mesh is the edge of this matrix: a declared port is open to the edges' addresses only (bug
    // nftables-edge-ingress), so the VM's address is the edge list.
    await applyOperation({ op: "nftables.apply", ruleset: renderNftables(PAIRS, [ADDR.vm]) });
    await ensureBridge(BRIDGE_A, GATEWAY_A);
    await ensureBridge(BRIDGE_B, GATEWAY_B);

    await replica(NS.a1, BRIDGE_A, ADDR.a1, GATEWAY_A);
    await replica(NS.a2, BRIDGE_A, ADDR.a2, GATEWAY_A);
    await replica(NS.b1, BRIDGE_B, ADDR.b1, GATEWAY_B);
    await replica(NS.b2, BRIDGE_B, ADDR.b2, GATEWAY_B);

    // The VM: the host end is the mesh interface (wg0), the namespace holds the VM address and the peer address.
    await run(["ip", "netns", "add", NS.vm]);
    await run(["ip", "link", "add", "wg0", "type", "veth", "peer", "name", "eth0", "netns", NS.vm]);
    await run(["ip", "addr", "add", "10.200.4.5/16", "dev", "wg0"]);
    await run(["ip", "link", "set", "wg0", "up"]);
    // A /32 address with an on-link gateway: a /16 here would make the mesh prefix on-link, and the VM would ARP for
    // the other VM instead of sending it through wg0.
    await run(["ip", "-n", NS.vm, "addr", "add", `${ADDR.vm}/32`, "dev", "eth0"]);
    await run(["ip", "-n", NS.vm, "link", "set", "eth0", "up"]);
    await run([
      "ip",
      "-n",
      NS.vm,
      "route",
      "add",
      "default",
      "via",
      "10.200.4.5",
      "dev",
      "eth0",
      "onlink",
    ]);

    // Another VM. This mesh has one wg0, and a packet from the VM to a local address of its own namespace is never
    // forwarded, so the other VM sits behind a second interface (wg1) and the route to it leaves through wg1.
    await run(["ip", "netns", "add", NS.vm2]);
    await run([
      "ip",
      "link",
      "add",
      "wg1",
      "type",
      "veth",
      "peer",
      "name",
      "eth0",
      "netns",
      NS.vm2,
    ]);
    // A subnet of its own: a second /16 on the mesh space would give the host two connected routes for the same prefix.
    await run(["ip", "addr", "add", "10.201.4.6/24", "dev", "wg1"]);
    await run(["ip", "link", "set", "wg1", "up"]);
    await run(["ip", "-n", NS.vm2, "addr", "add", `${ADDR.vmPeer}/32`, "dev", "eth0"]);
    await run(["ip", "-n", NS.vm2, "link", "set", "eth0", "up"]);
    await run([
      "ip",
      "-n",
      NS.vm2,
      "route",
      "add",
      "default",
      "via",
      "10.201.4.6",
      "dev",
      "eth0",
      "onlink",
    ]);
    await run(["ip", "route", "add", `${ADDR.vmPeer}/32`, "dev", "wg1"]);

    // The internet and the metadata address: one namespace owns both, behind the host's default-forward path.
    await run(["ip", "netns", "add", NS.inet]);
    await run([
      "ip",
      "link",
      "add",
      "hinet",
      "type",
      "veth",
      "peer",
      "name",
      "eth0",
      "netns",
      NS.inet,
    ]);
    await run(["ip", "addr", "add", "198.51.100.1/24", "dev", "hinet"]);
    await run(["ip", "link", "set", "hinet", "up"]);
    await run(["ip", "-n", NS.inet, "addr", "add", `${ADDR.internet}/24`, "dev", "eth0"]);
    await run(["ip", "-n", NS.inet, "addr", "add", `${ADDR.metadata}/32`, "dev", "eth0"]);
    await run(["ip", "-n", NS.inet, "link", "set", "eth0", "up"]);
    await run(["ip", "-n", NS.inet, "route", "add", "default", "via", "198.51.100.1"]);
    await run(["ip", "route", "add", `${ADDR.metadata}/32`, "dev", "hinet"]);

    for (const ns of [NS.a2, NS.b2, NS.vm, NS.vm2, NS.inet]) startListener(ns);
    // The listeners bind within a moment of starting; the probes below would otherwise race them.
    await Bun.sleep(1000);

    for (const [row, source] of SOURCES.entries())
      for (const [column, destination] of DESTINATIONS.entries()) {
        const key = `${row},${column}`;
        matrix.set(key, verdictOf(await probe(source.ns, destination.ip)));
      }
  }, 300_000);

  afterAll(async () => {
    for (const proc of listeners) proc.kill();
    for (const ns of Object.values(NS)) await removeNamespace(ns);
    await tryRun(["ip", "link", "del", "wg0"]);
    await tryRun(["ip", "route", "del", `${ADDR.metadata}/32`, "dev", "hinet"]);
    await tryRun(["ip", "link", "del", BRIDGE_A]);
    await tryRun(["ip", "link", "del", BRIDGE_B]);
    await tryRun(["nft", "delete", "table", "inet", "scalia"]);
  });

  test("every cell of the matrix was measured", () => {
    expect(matrix.size).toBe(SOURCES.length * DESTINATIONS.length);
  });

  for (const [row, source] of SOURCES.entries())
    for (const [column, destination] of DESTINATIONS.entries()) {
      const key = `${row},${column}`;
      test(`${source.name} -> ${destination.name}: ${EXPECTED[key]}`, () => {
        expect(matrix.get(key)).toBe(EXPECTED[key]);
      });
    }

  // The control: the same topology with the drops removed. Every cell the policy denied must open, so the denials come
  // from the policy and not from routing, a missing listener or the reply path.
  test("with the drops removed, every denied cell opens: the policy causes each denial", async () => {
    await applyOperation({
      op: "nftables.apply",
      ruleset:
        "delete table inet scalia\ntable inet scalia {\n  chain forward {\n    type filter hook forward priority 0; policy accept;\n  }\n}\n",
    });
    for (const [row, source] of SOURCES.entries())
      for (const [column, destination] of DESTINATIONS.entries()) {
        const key = `${row},${column}`;
        if (EXPECTED[key] !== "denied") continue;
        const opened = verdictOf(await probe(source.ns, destination.ip));
        expect({ cell: `${source.name} -> ${destination.name}`, opened }).toEqual({
          cell: `${source.name} -> ${destination.name}`,
          opened: "allowed",
        });
      }
  });
});
