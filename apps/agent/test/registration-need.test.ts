import { expect, test } from "bun:test";
import { registrationNeed } from "@/net/registration";

// spec vm-reenroll (FR-004): agent-net registers when it has no identity, and again when its stored certificate has expired
// or cannot be read; a valid certificate is kept. The certificate's window comes from the identity file's PEM.
const window = (notAfter: string) => () => ({
  notBefore: new Date("2026-11-28T00:00:00Z"),
  notAfter: new Date(notAfter),
});
const identity = JSON.stringify({ vmId: "vm-1", certificatePem: "PEM", panelVersion: "1" });
const now = new Date("2026-11-29T12:00:00Z");

test("no identity, an expired or unreadable certificate need a registration; a valid one does not", () => {
  expect(registrationNeed(undefined, now)).toBe("register");
  expect(registrationNeed(identity, now, window("2026-11-29T00:00:00Z"))).toBe("re-enroll");
  expect(registrationNeed(identity, now, () => undefined)).toBe("re-enroll");
  expect(registrationNeed("not json", now)).toBe("re-enroll");
  expect(registrationNeed(identity, now, window("2026-11-30T00:00:00Z"))).toBe("valid");
});
