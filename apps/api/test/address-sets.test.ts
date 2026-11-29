import { expect, test } from "bun:test";
import { type AddressRow, addressSetsFor, hostingVms } from "@/network/address-sets";

// T051 (gap found on 2026-11-29): the panel never published address sets, so the internal DNS answered nothing.
const row = (over: Partial<AddressRow>): AddressRow => ({
  vmId: "vm-1",
  ip: "10.96.16.2",
  status: "running",
  serviceName: "api",
  envName: "production",
  projectSlug: "web",
  ...over,
});

test("a VM gets the set of each environment it hosts, with that environment's replicas on every VM", () => {
  const rows = [
    row({}),
    row({ vmId: "vm-2", ip: "10.96.20.2", serviceName: "worker" }),
    row({ vmId: "vm-2", ip: "10.96.20.34", projectSlug: "billing", serviceName: "api" }),
  ];
  expect(addressSetsFor("vm-1", rows)).toEqual({
    "web.production": [
      { service: "api", ip: "10.96.16.2", healthy: true },
      { service: "worker", ip: "10.96.20.2", healthy: true },
    ],
  });
});

test("another project's set never reaches a VM that does not host it", () => {
  const rows = [row({}), row({ vmId: "vm-2", projectSlug: "billing", ip: "10.96.20.2" })];
  expect(Object.keys(addressSetsFor("vm-1", rows))).toEqual(["web.production"]);
});

test("a placed replica is listed as not healthy, and a stopped one is gone", () => {
  const rows = [row({ status: "placed" }), row({ ip: "10.96.16.3", status: "stopped" })];
  expect(addressSetsFor("vm-1", rows)).toEqual({
    "web.production": [{ service: "api", ip: "10.96.16.2", healthy: false }],
  });
  expect(hostingVms(rows)).toEqual(["vm-1"]);
});
