import { beforeAll, describe, expect, test } from "bun:test";
import { createSystemExecutor, runOperation } from "@/exec/agent-exec";

// Runs only inside a Linux VM as root, with SCALIA_VM_TESTS=1: it loads real nftables rules and configures a real
// WireGuard interface. The planner names the interface wg0 and the table inet scalia, so run it on a VM that has no
// other WireGuard interface.
const enabled = process.env.SCALIA_VM_TESTS === "1";
const executor = createSystemExecutor();

const run = async (args: ReadonlyArray<string>): Promise<string> => {
  const result = await executor.run([...args]);
  if (result.exitCode !== 0)
    throw new Error(`${args.join(" ")} exited ${result.exitCode}: ${result.output}`);
  return result.output;
};

// One allowed source inside the mesh; the table is replaced whole, the way the planner applies it.
const ruleset = (source: string): string => `table inet scalia {
  set mesh {
    type ipv4_addr
    elements = { ${source} }
  }
  chain input {
    type filter hook input priority 0; policy drop;
    ip saddr @mesh accept
  }
}
`;

describe.skipIf(!enabled)("agent operations on a real VM", () => {
  beforeAll(async () => {
    await run(["mkdir", "-p", "/run/scalia"]);
    await executor.run(["nft", "delete", "table", "inet", "scalia"]);
    await executor.run(["ip", "link", "del", "wg0"]);
    await run(["ip", "link", "add", "wg0", "type", "wireguard"]);
  });

  test("nftables.apply loads the ruleset, and a broken one leaves the table as it was", async () => {
    const first = await runOperation(
      { op: "nftables.apply", ruleset: ruleset("10.200.8.5") },
      executor,
    );
    expect(first.ok).toBe(true);
    expect(await run(["nft", "list", "table", "inet", "scalia"])).toContain("10.200.8.5");

    const broken = await runOperation(
      {
        op: "nftables.apply",
        ruleset: "table inet scalia {\n  chain input { this is not nft }\n}\n",
      },
      executor,
    );
    expect(broken.ok).toBe(false);
    const listed = await run(["nft", "list", "table", "inet", "scalia"]);
    expect(listed).toContain("10.200.8.5");
    expect(listed).not.toContain("this is not nft");
  });

  test("nftables.apply replaces the table when it names the old one for deletion", async () => {
    const replaced = await runOperation(
      { op: "nftables.apply", ruleset: `delete table inet scalia\n${ruleset("10.200.8.6")}` },
      executor,
    );
    expect(replaced.ok).toBe(true);
    const listed = await run(["nft", "list", "table", "inet", "scalia"]);
    expect(listed).toContain("10.200.8.6");
    expect(listed).not.toContain("10.200.8.5");
  });

  test("wireguard.apply sets the address and MTU and syncs the peers", async () => {
    const privateKey = (await run(["wg", "genkey"])).trim();
    const peerKey = (await run(["wg", "genkey"])).trim();
    const peerPublic = (await run(["sh", "-c", `printf %s '${peerKey}' | wg pubkey`])).trim();
    const config = `[Interface]
PrivateKey = ${privateKey}
Address = 10.200.4.5/22
MTU = 1420
ListenPort = 51820

[Peer]
PublicKey = ${peerPublic}
AllowedIPs = 10.200.8.9/32, 10.200.8.0/22
`;
    const result = await runOperation({ op: "wireguard.apply", config }, executor);
    expect(result.ok).toBe(true);

    const link = await run(["ip", "-j", "link", "show", "dev", "wg0"]);
    expect(JSON.parse(link)[0].mtu).toBe(1420);
    const addr = await run(["ip", "-j", "addr", "show", "dev", "wg0"]);
    expect(addr).toContain("10.200.4.5");
    expect(await run(["wg", "show", "wg0", "peers"])).toContain(peerPublic);
    expect(await run(["wg", "show", "wg0", "allowed-ips"])).toContain("10.200.8.0/22");
    // The file the planner wrote carries no address, MTU or key the operator did not send.
    const written = await Bun.file("/run/scalia/wg.conf").text();
    expect(written).not.toContain("Address");
    expect(written).not.toContain("MTU");
  });

  test("bridge.apply creates a per-project bridge with its address and MTU, and a second run keeps it", async () => {
    const name = `scalia-${crypto.randomUUID().replace(/-/g, "").slice(0, 8)}`;
    const op = { op: "bridge.apply" as const, name, address: "10.200.8.1/27", mtu: 1380 };
    expect((await runOperation(op, executor)).ok).toBe(true);
    // The same desired state again: the bridge already exists, which is success, and nothing else changes.
    expect((await runOperation(op, executor)).ok).toBe(true);
    try {
      const link = JSON.parse(await run(["ip", "-j", "-d", "link", "show", "dev", name]));
      expect(link[0].mtu).toBe(1380);
      expect(link[0].linkinfo?.info_kind).toBe("bridge");
      expect(await run(["ip", "-j", "addr", "show", "dev", name])).toContain("10.200.8.1");
    } finally {
      await executor.run(["ip", "link", "del", name]);
    }
  });
});
