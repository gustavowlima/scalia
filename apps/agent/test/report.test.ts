import { expect, test } from "bun:test";
import type { Capabilities } from "@/net/report";
import { buildBootReport } from "@/net/report";

const osDigest = `sha256:${"c".repeat(64)}`;
const capabilities: Capabilities = {
  kvm: true,
  vtpm: false,
  cpus: 4,
  memoryMb: 8192,
  diskMb: 51200,
};

test("a boot report refuses a digest that is not sha256 with 64 hex characters", () => {
  expect(buildBootReport({ osDigest: "md5:abc", capabilities }).ok).toBe(false);
  expect(buildBootReport({ osDigest: `sha256:${"c".repeat(63)}`, capabilities }).ok).toBe(false);
  expect(buildBootReport({ osDigest: `sha256:${"C".repeat(64)}`, capabilities }).ok).toBe(false);
});

test("a boot report refuses negative cpus", () => {
  const result = buildBootReport({ osDigest, capabilities: { ...capabilities, cpus: -1 } });
  expect(result.ok).toBe(false);
});

test("a boot report refuses non-integer memory", () => {
  const result = buildBootReport({ osDigest, capabilities: { ...capabilities, memoryMb: 1.5 } });
  expect(result.ok).toBe(false);
});

test("a boot report carries only the listed fields", () => {
  // Extra keys from the caller are dropped: the report is built field by field.
  const withExtra = { ...capabilities, hostPath: "/var/lib/secret" };
  const result = buildBootReport({ osDigest, capabilities: withExtra });
  if (!result.ok) throw new Error(result.cause);
  expect(Object.keys(result.value).sort()).toEqual(["capabilities", "osDigest"]);
  expect(Object.keys(result.value.capabilities).sort()).toEqual([
    "cpus",
    "diskMb",
    "kvm",
    "memoryMb",
    "vtpm",
  ]);
});
