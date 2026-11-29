import { expect, test } from "bun:test";
import { mfaAtOf } from "@/auth/index";
import { canRevealSecret } from "@/secrets/policy";

// T054 (gap found on 2026-11-29): recentMfaAt was always null, so secret.reveal was refused for everyone. A user with 2FA on
// gets a session only after the code is verified; the session's creation is the time of the check.
const now = new Date("2026-11-29T12:00:00Z");
const minutesAgo = (minutes: number) => new Date(now.getTime() - minutes * 60_000);

test("a 2FA user's session carries its creation as the time of the second factor", () => {
  const createdAt = minutesAgo(5);
  expect(mfaAtOf({ user: { twoFactorEnabled: true }, session: { createdAt } })).toEqual(createdAt);
});

test("a user without 2FA has no second-factor time", () => {
  expect(
    mfaAtOf({ user: { twoFactorEnabled: false }, session: { createdAt: minutesAgo(1) } }),
  ).toBeNull();
  expect(mfaAtOf({ user: {}, session: { createdAt: minutesAgo(1) } })).toBeNull();
});

test("reveal is allowed in the 15 minutes after a 2FA sign-in, and refused after", () => {
  const fresh = mfaAtOf({
    user: { twoFactorEnabled: true },
    session: { createdAt: minutesAgo(5) },
  });
  const stale = mfaAtOf({
    user: { twoFactorEnabled: true },
    session: { createdAt: minutesAgo(20) },
  });
  expect(canRevealSecret({ role: "secret-reader", recentMfaAt: fresh }, now).allowed).toBe(true);
  expect(canRevealSecret({ role: "secret-reader", recentMfaAt: stale }, now).allowed).toBe(false);
});
