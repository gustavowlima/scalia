import { expect, test } from "bun:test";
import { endpointOf } from "@/agent/register";
import { meshConfigFor } from "@/network/mesh";
import type { VmRecord } from "@/rpc/store";

// spec wireguard-mesh: each VM's peers are the other VMs of its organization that have every peer fact.
const key = (c: string) => `${c.repeat(43)}=`;
const vm = (id: string, over: Partial<VmRecord> = {}): VmRecord => ({
  id,
  orgId: "org-1",
  name: id,
  roles: ["worker"],
  state: "ready",
  wgIp: `10.200.0.${id.length + 1}`,
  replicaBlock: "1",
  wgPublicKey: key("A"),
  wgEndpoint: "192.168.139.10:51820",
  ...over,
});

test("a VM's config names its own address and every complete VM of its organization as a peer (FR-002)", () => {
  const self = vm("a", { wgIp: "10.200.0.2" });
  const peer = vm("bb", {
    wgIp: "10.200.0.3",
    replicaBlock: "4",
    wgPublicKey: key("B"),
    wgEndpoint: "192.168.139.20:51820",
  });
  const config = meshConfigFor(self, [self, peer]) ?? "";
  expect(config).toContain("Address = 10.200.0.2/32");
  expect(config).toContain(`PublicKey = ${key("B")}`);
  expect(config).toContain("Endpoint = 192.168.139.20:51820");
  expect(config).toContain("AllowedIPs = 10.200.0.3/32, 10.96.16.0/22");
  expect(config).not.toContain(`PublicKey = ${key("A")}`);
});

test("a VM of another organization, a decommissioned one, or one missing a fact is not a peer (FR-004)", () => {
  const self = vm("a");
  const { wgEndpoint: _endpoint, ...noEndpoint } = vm("dd");
  const others: ReadonlyArray<VmRecord> = [
    vm("b", { orgId: "org-2" }),
    vm("c", { state: "decommissioned" }),
    noEndpoint,
  ];
  expect(meshConfigFor(self, [self, ...others])).not.toContain("[Peer]");
});

test("the endpoint is the first forwarded IPv4 address on the mesh port (FR-001)", () => {
  expect(endpointOf("192.168.139.152, 10.0.0.1")).toBe("192.168.139.152:51820");
  expect(endpointOf("not-an-ip")).toBeUndefined();
  expect(endpointOf(undefined)).toBeUndefined();
});
