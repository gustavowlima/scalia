import { expect, test } from "bun:test";
import { planBridge, planNftables } from "@/exec/nftables";

const table = `table inet scalia {
  chain input {
    type filter hook input priority 0; policy drop;
  }
}
`;

test("the ruleset is one file loaded by one nft -f, so it applies as one transaction", () => {
  const plan = planNftables(table);
  expect(plan.commands).toEqual([["nft", "-f", "/run/scalia/nftables.nft"]]);
  expect(plan.files).toHaveLength(1);
});

test("the file adds then deletes the table before its definition, so every apply replaces it whole", () => {
  const contents = planNftables(table).files[0]?.contents ?? "";
  expect(contents).toBe(`add table inet scalia\ndelete table inet scalia\n${table}`);
});

test("an old-table delete line from the panel is not doubled, and nothing from the old table survives", () => {
  const contents = planNftables(`delete table inet scalia\n${table}`).files[0]?.contents ?? "";
  expect(contents.match(/delete table inet scalia/g)).toHaveLength(1);
  expect(
    contents.startsWith("add table inet scalia\ndelete table inet scalia\ntable inet scalia {"),
  ).toBe(true);
});

// Bug (assessed 2026-11-28, sc004 run): a replica unit names its network with Quadlet's Network=, and Quadlet resolves it as a
// Podman network. A bare Linux bridge is not one ("unable to find network with name or ID"), so the pair's bridge is a Podman
// network on the pair's subnet, with its gateway and MTU; podman creates the device when the first replica starts.
test("a bridge is a Podman network on the pair's subnet, with its gateway and MTU, and an existing one is success", () => {
  const plan = planBridge({
    op: "bridge.apply",
    name: "scalia-0a1b2c3d",
    address: "10.200.8.1/27",
    mtu: 1380,
  });
  expect(plan.commands).toEqual([
    [
      "podman",
      "network",
      "create",
      "--driver",
      "bridge",
      "--interface-name",
      "scalia-0a1b2c3d",
      "--subnet",
      "10.200.8.0/27",
      "--gateway",
      "10.200.8.1",
      "--opt",
      "mtu=1380",
      "scalia-0a1b2c3d",
    ],
  ]);
  expect(plan.firstMayExist).toBe(true);
});

test("the subnet of the pair is its address's network, whatever host address the gateway has", () => {
  const plan = planBridge({
    op: "bridge.apply",
    name: "scalia-35d28937",
    address: "10.96.0.33/27",
    mtu: 1420,
  });
  expect(plan.commands[0]).toContain("10.96.0.32/27");
  expect(plan.commands[0]).toContain("10.96.0.33");
});
