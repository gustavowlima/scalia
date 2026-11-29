import { expect, test } from "bun:test";
import type { Capabilities } from "@/net/report";
import { buildBootReport } from "@/net/report";

const os = { id: "ubuntu", version: "24.04", kernel: "6.8.0-48-generic" };
const capabilities: Capabilities = {
  kvm: true,
  vtpm: false,
  cpus: 4,
  memoryMb: 8192,
  diskMb: 51200,
};

// spec os-agnostic-hosts: the host's operating system is reported in the contract's form; a value outside it is refused.
test("a boot report refuses an operating system outside the contract's form", () => {
  expect(buildBootReport({ os: { ...os, id: "Ubuntu Linux" }, capabilities }).ok).toBe(false);
  expect(buildBootReport({ os: { ...os, kernel: "" }, capabilities }).ok).toBe(false);
  expect(buildBootReport({ os: { ...os, version: "" }, capabilities }).ok).toBe(true);
});

test("a boot report refuses negative cpus", () => {
  const result = buildBootReport({ os, capabilities: { ...capabilities, cpus: -1 } });
  expect(result.ok).toBe(false);
});

test("a boot report refuses non-integer memory", () => {
  const result = buildBootReport({ os, capabilities: { ...capabilities, memoryMb: 1.5 } });
  expect(result.ok).toBe(false);
});

test("a boot report carries only the listed fields", () => {
  // Extra keys from the caller are dropped: the report is built field by field.
  const withExtra = { ...capabilities, hostPath: "/var/lib/secret" };
  const result = buildBootReport({ os, capabilities: withExtra });
  if (!result.ok) throw new Error(result.cause);
  expect(Object.keys(result.value).sort()).toEqual(["capabilities", "os"]);
  expect(Object.keys(result.value.capabilities).sort()).toEqual([
    "cpus",
    "diskMb",
    "kvm",
    "memoryMb",
    "vtpm",
  ]);
});
