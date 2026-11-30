import { expect, test } from "bun:test";
import { nextVmWgIp, vmWgIp } from "@/network/ipam";

// FR-008: a VM registers with the next free address of 10.200.0.0/16, so no two VMs share a WireGuard address.
test("the first VM gets 10.200.0.1 @vm-firewall-ruleset @FR-008", () => {
  expect(nextVmWgIp([])).toEqual({ ok: true, value: "10.200.0.1" });
});

test("the next VM skips every address already held, whatever order they come in @vm-firewall-ruleset @FR-008", () => {
  expect(nextVmWgIp(["10.200.0.2", "10.200.0.1"])).toEqual({ ok: true, value: "10.200.0.3" });
  expect(nextVmWgIp(["10.200.0.1", "10.200.0.3"])).toEqual({ ok: true, value: "10.200.0.2" });
});

test("addresses outside the VM range are ignored, not counted as held", () => {
  expect(nextVmWgIp(["10.96.0.1", "192.168.1.1"])).toEqual({ ok: true, value: "10.200.0.1" });
});

test("a full VM range is refused with its cause and fix", () => {
  const held: string[] = [];
  for (let index = 1; index <= 65534; index++) {
    const address = vmWgIp(index);
    if (address.ok) held.push(address.value);
  }
  const result = nextVmWgIp(held);
  expect(result.ok).toBe(false);
  if (!result.ok) expect(result.cause).toContain("taken");
});
