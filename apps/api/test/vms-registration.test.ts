import { expect, test } from "bun:test";
import { consumeRegistrationToken, createRegistrationToken } from "@/vms/registration";

const HOUR = 60 * 60 * 1000;
const now = Date.UTC(2026, 10, 27, 12);
const base = { orgId: "org-1", roles: ["worker"], expiresAt: now + HOUR, now };

const issue = () => {
  const result = createRegistrationToken(base);
  if (!result.ok) throw new Error(result.cause);
  return result.value;
};

test("the plain token is returned once and the stored record keeps only its hash", () => {
  const { token, record } = issue();
  expect(token).toMatch(/^[0-9a-f]{64}$/);
  const expectedHash = new Bun.CryptoHasher("sha256").update(token).digest("hex");
  expect(record.tokenHash).toBe(expectedHash);
  expect(JSON.stringify(record)).not.toContain(token);
  expect(record.usedAt).toBeNull();
});

test("a token is marked used on first consumption and refused on the second", () => {
  const { token, record } = issue();
  const first = consumeRegistrationToken(record, token, now + 1);
  expect(first).toEqual({ ok: true, value: { ...record, usedAt: now + 1 } });
  if (!first.ok) return;
  const second = consumeRegistrationToken(first.value, token, now + 2);
  expect(second.ok).toBe(false);
});

test("an expired token is refused", () => {
  const { token, record } = issue();
  expect(consumeRegistrationToken(record, token, record.expiresAt).ok).toBe(false);
});

test("a wrong token is refused", () => {
  const { record } = issue();
  expect(consumeRegistrationToken(record, "0".repeat(64), now).ok).toBe(false);
});

test("a 25-hour expiry is refused", () => {
  const result = createRegistrationToken({ ...base, expiresAt: now + 25 * HOUR });
  expect(result.ok).toBe(false);
});

test("an expiry that is not in the future is refused", () => {
  expect(createRegistrationToken({ ...base, expiresAt: now }).ok).toBe(false);
});

test("an unknown role is refused and an empty role list is refused", () => {
  expect(createRegistrationToken({ ...base, roles: ["admin"] }).ok).toBe(false);
  expect(createRegistrationToken({ ...base, roles: [] }).ok).toBe(false);
});

test("every VM role is accepted", () => {
  const result = createRegistrationToken({
    ...base,
    roles: ["worker", "edge", "control", "builder"],
  });
  expect(result.ok).toBe(true);
});
