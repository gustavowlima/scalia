import { expect, test } from "bun:test";
import { pairBridgeName } from "@/network/pair-bridge";

// spec 003, Decision 1 and FR-003: the name has the agent's BridgeName shape, is stable for one environment, and differs
// between environments over a sample (a collision in the sample would be a real 8-hex collision, which the placer refuses).

const BRIDGE = /^scalia-[0-9a-f]{8}$/;

test("the name matches the agent's BridgeName shape", () => {
  expect(pairBridgeName("env-1")).toMatch(BRIDGE);
  expect(pairBridgeName("0b8f0a6e-2d1c-4f7a-9b3e-5a1c2d3e4f50")).toMatch(BRIDGE);
});

test("the same environment id always gives the same name", () => {
  expect(pairBridgeName("env-1")).toBe(pairBridgeName("env-1"));
});

test("1000 environment ids give 1000 distinct names", () => {
  const names = new Set(Array.from({ length: 1000 }, (_, i) => pairBridgeName(`env-${i}`)));
  expect(names.size).toBe(1000);
});
