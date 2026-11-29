import { expect, test } from "bun:test";
import { classifyVmOsDigest, deriveVmState, isolatesFromScheduling } from "@/vms/state";

const expected = `sha256:${"a".repeat(64)}`;
const other = `sha256:${"b".repeat(64)}`;

test("a matching digest gives match and a different digest gives drift", () => {
  expect(classifyVmOsDigest({ reportedDigest: expected, expectedDigest: expected })).toBe("match");
  expect(classifyVmOsDigest({ reportedDigest: other, expectedDigest: expected })).toBe("drift");
});

test("a VM that has not reported a digest is unknown", () => {
  expect(classifyVmOsDigest({ reportedDigest: null, expectedDigest: expected })).toBe("unknown");
});

test("a ready VM with drift moves to drift", () => {
  expect(deriveVmState({ current: "ready", osDigestResult: "drift" })).toEqual({
    ok: true,
    value: "drift",
  });
});

test("a drift VM with a matching digest moves back to ready", () => {
  const osDigestResult = classifyVmOsDigest({ reportedDigest: expected, expectedDigest: expected });
  expect(deriveVmState({ current: "drift", osDigestResult })).toEqual({ ok: true, value: "ready" });
});

test("a drift VM stays drift while the digest still differs or is unknown", () => {
  expect(deriveVmState({ current: "drift", osDigestResult: "drift" })).toEqual({
    ok: true,
    value: "drift",
  });
  expect(deriveVmState({ current: "drift", osDigestResult: "unknown" })).toEqual({
    ok: true,
    value: "drift",
  });
});

test("a decommissioned VM is not moved by a digest result", () => {
  expect(deriveVmState({ current: "decommissioned", osDigestResult: "drift" })).toEqual({
    ok: true,
    value: "decommissioned",
  });
  expect(deriveVmState({ current: "decommissioned", osDigestResult: "match" })).toEqual({
    ok: true,
    value: "decommissioned",
  });
});

test("drift and ready isolate differently from scheduling", () => {
  expect(isolatesFromScheduling("drift")).toBe(true);
  expect(isolatesFromScheduling("ready")).toBe(false);
});

test("a VM still registering receives no replicas", () => {
  expect(isolatesFromScheduling("registering")).toBe(true);
});

// Bug registering-never-ready: nothing moved a registered VM to ready, so the scheduler never placed a replica on it (found
// validating on OrbStack). Its first boot report finishes the registration: a digest that matches, or no expected digest to
// compare with, makes it ready; a digest that differs keeps it registering (the machine has no registering -> drift).
test("a registering VM's boot report makes it ready, unless its digest differs from the expected one", () => {
  expect(deriveVmState({ current: "registering", osDigestResult: "match" })).toEqual({
    ok: true,
    value: "ready",
  });
  expect(deriveVmState({ current: "registering", osDigestResult: "unknown" })).toEqual({
    ok: true,
    value: "ready",
  });
  expect(deriveVmState({ current: "registering", osDigestResult: "drift" })).toEqual({
    ok: true,
    value: "registering",
  });
});
