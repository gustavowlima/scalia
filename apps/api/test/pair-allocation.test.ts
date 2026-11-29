import { expect, test } from "bun:test";
import { firstFreeIndex } from "@/network/ipam";

// The first index no record holds (the environment's pair index on a VM's block, or the VM's replica block), below a limit.
test("the first free index is the lowest one no record holds, and none when all are held", () => {
  expect(firstFreeIndex([], 32)).toBe(0);
  expect(firstFreeIndex([0, 1, 3], 32)).toBe(2);
  expect(
    firstFreeIndex(
      Array.from({ length: 32 }, (_, i) => i),
      32,
    ),
  ).toBeUndefined();
});
