import { expect, test } from "bun:test";
import { newVerificationToken, txtRecordFor, validateCustomHost } from "@/domains/custom";
import { renewalAction } from "@/domains/renew";

test("custom hosts must be fully qualified domain names", () => {
  expect(validateCustomHost("App.Example.com")).toEqual({ ok: true, value: "app.example.com" });
  expect(validateCustomHost("a-b.example.co").ok).toBe(true);
  for (const host of [
    "localhost",
    "",
    "10.0.0.1",
    "::1",
    "*.example.com",
    "example.com.",
    "under_score.example.com",
    "-lead.example.com",
    `${"a".repeat(64)}.example.com`,
    `${"a".repeat(63)}.${"b".repeat(63)}.${"c".repeat(63)}.${"d".repeat(63)}`,
  ])
    expect(validateCustomHost(host).ok).toBe(false);
});

test("verification token is 32 random bytes as hex, and the TXT record follows the contract", () => {
  const token = newVerificationToken();
  expect(token).toMatch(/^[0-9a-f]{64}$/);
  expect(newVerificationToken()).not.toBe(token);
  expect(txtRecordFor("app.example.com", "abc")).toEqual({
    name: "_scalia-verify.app.example.com",
    value: "scalia-verify=abc",
  });
});

test("renewal runs at 30 days, alerts at 21 days", () => {
  const now = new Date("2026-01-01T00:00:00Z");
  const daysFrom = (days: number) => new Date(now.getTime() + days * 86_400_000);
  expect(renewalAction(daysFrom(31), now)).toBe("ok");
  expect(renewalAction(daysFrom(30), now)).toBe("renew");
  expect(renewalAction(daysFrom(22), now)).toBe("renew");
  expect(renewalAction(daysFrom(21), now)).toBe("alert");
  expect(renewalAction(daysFrom(-1), now)).toBe("alert");
});
