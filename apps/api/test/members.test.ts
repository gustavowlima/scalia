import { expect, test } from "bun:test";
import {
  canRemoveMember,
  canSetRole,
  createApiTokenExpiry,
  hashApiToken,
  verifyApiTokenExpiry,
} from "@/members/rules";

test("the last owner cannot be removed", () => {
  expect(canRemoveMember(["ana"], "ana").ok).toBe(false);
  expect(canRemoveMember(["ana", "ana"], "ana").ok).toBe(false);
  expect(canRemoveMember(["ana", "bruno"], "ana").ok).toBe(true);
  expect(canRemoveMember(["ana"], "carla").ok).toBe(true);
});

test("api tokens are stored as sha256 digests", () => {
  expect(hashApiToken("abc")).toBe(
    "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
  );
});

test("token expiry is mandatory and bounded to 365 days", () => {
  const now = new Date("2026-01-01T00:00:00Z");
  expect(createApiTokenExpiry(now, undefined).ok).toBe(false);
  expect(createApiTokenExpiry(now, null).ok).toBe(false);
  expect(createApiTokenExpiry(now, 0).ok).toBe(false);
  expect(createApiTokenExpiry(now, 366).ok).toBe(false);
  expect(createApiTokenExpiry(now, 1.5).ok).toBe(false);
  expect(createApiTokenExpiry(now, 365)).toEqual({
    ok: true,
    value: new Date("2027-01-01T00:00:00Z"),
  });
});

test("expired and revoked tokens are refused", () => {
  const expiresAt = new Date("2026-02-01T00:00:00Z");
  expect(verifyApiTokenExpiry(expiresAt, new Date("2026-01-31T00:00:00Z")).ok).toBe(true);
  expect(verifyApiTokenExpiry(expiresAt, expiresAt).ok).toBe(false);
  expect(verifyApiTokenExpiry(expiresAt, new Date("2026-01-31T00:00:00Z"), true).ok).toBe(false);
});

// T052: the role-change rule member.set applies.
test("only an owner makes or changes an owner, and the last owner keeps the role", () => {
  const owners = ["ana"];
  expect(
    canSetRole({
      callerIsOwner: false,
      owners,
      target: "bia",
      currentRole: "viewer",
      nextRole: "owner",
    }).ok,
  ).toBe(false);
  expect(
    canSetRole({
      callerIsOwner: false,
      owners,
      target: "ana",
      currentRole: "owner",
      nextRole: "admin",
    }).ok,
  ).toBe(false);
  expect(
    canSetRole({
      callerIsOwner: true,
      owners,
      target: "ana",
      currentRole: "owner",
      nextRole: "admin",
    }).ok,
  ).toBe(false);
  expect(
    canSetRole({
      callerIsOwner: true,
      owners: ["ana", "bia"],
      target: "ana",
      currentRole: "owner",
      nextRole: "admin",
    }).ok,
  ).toBe(true);
  expect(
    canSetRole({
      callerIsOwner: false,
      owners,
      target: "bia",
      currentRole: undefined,
      nextRole: "deployer",
    }).ok,
  ).toBe(true);
});
