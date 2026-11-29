import { expect, test } from "bun:test";
import { buildRegistrationRequest } from "@/net/registration";
import type { Capabilities } from "@/net/report";

const PUBLIC_KEY =
  "-----BEGIN PUBLIC KEY-----\nMCowBQYDK2VwAyEAabc123==\n-----END PUBLIC KEY-----\n";
const DIGEST = `sha256:${"a".repeat(64)}`;
const hardware: Capabilities = { kvm: true, vtpm: false, cpus: 4, memoryMb: 8192, diskMb: 51200 };
const DELIVERY_KEY = `${"A".repeat(87)}=`;
const WIREGUARD_KEY = `${"B".repeat(43)}=`;

const requestWith = (overrides: Record<string, unknown>) =>
  buildRegistrationRequest({
    registrationToken: "token-1",
    csrPublicKeyPem: PUBLIC_KEY,
    osDigest: DIGEST,
    hardware,
    deliveryPublicKey: DELIVERY_KEY,
    wireguardPublicKey: WIREGUARD_KEY,
    ...overrides,
  });

test("registration sends the hardware capabilities and the validated digest", () => {
  const result = requestWith({});
  if (!result.ok) throw new Error(result.error.cause);
  expect(result.value.hardware).toEqual(hardware);
  expect(result.value.osDigest).toBe(DIGEST);
});

test("registration carries only the listed hardware fields", () => {
  const result = requestWith({ hardware: { ...hardware, hostPath: "/var/lib/secret" } });
  if (!result.ok) throw new Error(result.error.cause);
  expect(Object.keys(result.value.hardware).sort()).toEqual([
    "cpus",
    "diskMb",
    "kvm",
    "memoryMb",
    "vtpm",
  ]);
});

test("registration refuses a digest that is not lowercase sha256 hex", () => {
  for (const osDigest of ["md5:abc", `sha256:${"a".repeat(63)}`, `sha256:${"A".repeat(64)}`]) {
    const result = requestWith({ osDigest });
    expect(result.ok ? "ok" : result.error.kind).toBe("invalid-report");
  }
});

test("registration refuses hardware values the boot report rejects", () => {
  const negativeCpus = requestWith({ hardware: { ...hardware, cpus: -1 } });
  expect(negativeCpus.ok ? "ok" : negativeCpus.error.kind).toBe("invalid-report");
  const textKvm = requestWith({ hardware: { ...hardware, kvm: "yes" } });
  expect(textKvm.ok ? "ok" : textKvm.error.kind).toBe("invalid-report");
});

test("registration refuses a delivery key or WireGuard key that is not the right shape", () => {
  const badDelivery = requestWith({ deliveryPublicKey: "short" });
  expect(badDelivery.ok ? "ok" : badDelivery.error.kind).toBe("invalid-keys");
  const badWireguard = requestWith({ wireguardPublicKey: `${"B".repeat(44)}` });
  expect(badWireguard.ok ? "ok" : badWireguard.error.kind).toBe("invalid-keys");
});

test("registration carries the delivery and WireGuard public keys unchanged", () => {
  const result = requestWith({});
  if (!result.ok) throw new Error(result.error.cause);
  expect(result.value.deliveryPublicKey).toBe(DELIVERY_KEY);
  expect(result.value.wireguardPublicKey).toBe(WIREGUARD_KEY);
});
