import { expect, test } from "bun:test";
import { ACTIONS, authorize, can, ROLES } from "@/authz/policy";

test("every role has an explicit answer for every action", () => {
  for (const role of ROLES)
    for (const action of ACTIONS) expect(typeof can(role, action)).toBe("boolean");
});

test("viewer reads, deployer deploys, secret-reader reveals only", () => {
  expect(can("viewer", "read")).toBe(true);
  expect(can("viewer", "deploy")).toBe(false);
  expect(can("deployer", "deploy")).toBe(true);
  expect(can("deployer", "reveal-secret")).toBe(false);
  expect(can("secret-reader", "reveal-secret")).toBe(true);
  expect(can("secret-reader", "deploy")).toBe(false);
});

test("a denied action returns a Forbidden with cause and fix", () => {
  const error = authorize("viewer", "deploy");
  expect(error?._tag).toBe("Forbidden");
  expect(error?.fix.length).toBeGreaterThan(0);
  expect(authorize("owner", "manage")).toBeNull();
});
