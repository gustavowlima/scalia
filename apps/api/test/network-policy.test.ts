import { expect, test } from "bun:test";
import type { PairSet } from "@/network/policy";
import { renderNftables } from "@/network/policy";

const pairs: PairSet[] = [
  {
    name: "prod_app",
    bridge: "scalia-0a1b2c3d",
    addresses: ["10.96.0.34", "10.96.4.66"],
    ingress: [8080],
  },
  { name: "dev_api", bridge: "scalia-deadbeef", addresses: ["10.96.0.66"] },
];

const lines = (text: string) => text.split("\n").map((line) => line.trim());

// The agent's nftables.apply accepts only this header (packages/contracts/src/agent-operations.ts): the table is
// deleted first and then declared, so the apply replaces the table in one transaction.
test("the ruleset starts with the delete line the nftables.apply contract requires", () => {
  expect(renderNftables(pairs)).toMatch(/^delete table inet scalia\ntable inet scalia \{/);
});

test("each container bridge may send only the addresses of its own pair", () => {
  const text = renderNftables(pairs);
  expect(text).toContain('iifname "scalia-0a1b2c3d" ip saddr != @prod_app drop');
  expect(text).toContain('iifname "scalia-deadbeef" ip saddr != @dev_api drop');
});

test("WireGuard peers may send only from the replica and VM address space", () => {
  expect(renderNftables(pairs)).toContain(
    'iifname "wg0" ip saddr != { 10.96.0.0/12, 10.200.0.0/16 } drop',
  );
});

test("the metadata address is dropped before any accept rule", () => {
  const text = renderNftables(pairs);
  const drop = text.indexOf("ip daddr 169.254.169.254 drop");
  expect(drop).toBeGreaterThan(-1);
  for (const accept of ["ct state established,related accept", "ip saddr @prod_app ip daddr"])
    expect(drop).toBeLessThan(text.indexOf(accept));
});

test("antispoofing runs before the established and same-pair accepts", () => {
  const body = lines(renderNftables(pairs));
  const lastAntispoof = Math.max(
    body.findIndex((line) => line.includes("scalia-deadbeef") && line.includes("drop")),
    body.findIndex((line) => line.startsWith('iifname "wg0" ip saddr')),
  );
  const firstAccept = body.findIndex((line) => line.endsWith("accept"));
  expect(lastAntispoof).toBeLessThan(firstAccept);
});

test("edges reach the declared ports of the replicas, and no others", () => {
  // The rule names the edges: a declared port is open to an edge VM's address, not to any mesh peer (see the test below).
  const text = renderNftables(pairs, ["10.200.2.1"]);
  expect(text).toContain('iifname "wg0" ip saddr @edges ip daddr @prod_app tcp dport 8080 accept');
  expect(text).not.toContain("@dev_api tcp dport");
  // The ingress accept must come before the private-range drop, since replica addresses are private.
  expect(text.indexOf("tcp dport 8080 accept")).toBeLessThan(text.indexOf("10.0.0.0/8"));
});

test("the chain defaults to drop, private destinations are dropped, public egress is the last accept", () => {
  const body = lines(renderNftables(pairs));
  expect(body).toContain("type filter hook forward priority 0; policy drop;");
  const privateDrop = body.findIndex((line) => line.startsWith("ip daddr { 10.0.0.0/8"));
  expect(privateDrop).toBeGreaterThan(-1);
  expect(body[privateDrop + 1]).toBe("accept");
});

test("invalid bridge names and ports are refused before rendering", () => {
  expect(() => renderNftables([{ name: "x", bridge: "eth0", addresses: [] }])).toThrow();
  expect(() =>
    renderNftables([{ name: "x", bridge: "scalia-0a1b2c3d", addresses: [], ingress: [70000] }]),
  ).toThrow();
});

// Bug (assessed 2026-11-28, mesh test): a replica port declared for edges was accepted from any WireGuard peer, so a replica of
// another project on a VM that did not filter could reach it. Only the edge VMs' addresses may reach a declared port.
test("a declared replica port is reachable only from the edge VMs' addresses", () => {
  const text = renderNftables(pairs, ["10.200.2.1"]);
  expect(text).toContain("set edges {");
  expect(text).toContain("elements = { 10.200.2.1 }");
  expect(text).toContain('iifname "wg0" ip saddr @edges ip daddr @prod_app tcp dport 8080 accept');
  expect(text).not.toContain('iifname "wg0" ip daddr @prod_app tcp dport 8080 accept');
});

test("with no edge VM listed, no declared port is opened to the mesh", () => {
  const text = renderNftables(pairs, []);
  expect(text).not.toContain("tcp dport");
  expect(text).not.toContain("set edges");
});
