import { expect, test } from "bun:test";
import { classifyPresence, decideConvergence } from "@/vms/presence";

const now = 1_000_000;

test("presence at 59 s is reachable and at 61 s is unreachable", () => {
  expect(classifyPresence({ lastSeenAt: now - 59_000, now })).toBe("reachable");
  expect(classifyPresence({ lastSeenAt: now - 61_000, now })).toBe("unreachable");
});

test("a VM that was never seen is unknown", () => {
  expect(classifyPresence({ lastSeenAt: null, now })).toBe("unknown");
});

test("equal versions are skipped", () => {
  expect(decideConvergence({ panelVersion: 4, vmVersion: 4 })).toEqual({
    ok: true,
    value: "skip",
  });
});

test("a newer panel version is applied", () => {
  expect(decideConvergence({ panelVersion: 5, vmVersion: 4 })).toEqual({
    ok: true,
    value: "apply",
  });
});

test("a VM ahead of the panel is refused", () => {
  expect(decideConvergence({ panelVersion: 4, vmVersion: 5 }).ok).toBe(false);
});
