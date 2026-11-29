import { expect, test } from "bun:test";
import { pairGateway } from "@/network/ipam";

// spec 004 (FR-002): the bridge gateway of a pair is host .1 of its /27, with the subnet's prefix.

test("the gateway of a pair is host .1 of its subnet", () => {
  expect(pairGateway("10.96.16.0/27")).toEqual({ ok: true, value: "10.96.16.1/27" });
  expect(pairGateway("10.96.16.32/27")).toEqual({ ok: true, value: "10.96.16.33/27" });
});

test("a subnet without a prefix length is refused with a fix", () => {
  const refused = pairGateway("10.96.16.0");
  expect(refused.ok).toBe(false);
  if (!refused.ok) expect(refused.fix).toContain("pairSubnet");
});
