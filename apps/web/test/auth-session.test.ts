import { expect, test } from "bun:test";
import { fetchSession } from "@/lib/auth-http";

// The session answer is decoded with a Schema: a body of the panel's shape is read, a malformed one is unreadable.
const answerWith = async (body: unknown) => {
  const original = globalThis.fetch;
  globalThis.fetch = (async (_input: RequestInfo | URL, _init?: RequestInit) =>
    new Response(JSON.stringify(body), {
      status: 200,
      headers: { "content-type": "application/json" },
    })) as typeof fetch;
  try {
    return await fetchSession();
  } finally {
    globalThis.fetch = original;
  }
};

test("a session answer of the panel's shape is read, and its token is not kept @002-web @FR-003", async () => {
  const reply = await answerWith({
    session: {
      id: "s1",
      activeOrganizationId: null,
      token: "secret-token",
      expiresAt: "2026-12-01",
    },
    user: { id: "u1", name: "Ana", email: "ana@example.com", twoFactorEnabled: false, image: null },
  });
  expect(reply.ok).toBe(true);
  if (!reply.ok) return;
  expect(reply.value?.user.id).toBe("u1");
  expect(reply.value?.user.twoFactorEnabled).toBe(false);
  expect(reply.value?.session?.id).toBe("s1");
  expect(JSON.stringify(reply.value)).not.toContain("secret-token");
});

test("a signed-out answer is null, not a refusal @002-web @FR-001", async () => {
  expect(await answerWith(null)).toEqual({ ok: true, value: null });
});

test("a session answer without a user id is unreadable, with cause and fix @002-web @FR-010", async () => {
  const reply = await answerWith({ user: { name: "Ana" }, session: { id: "s1" } });
  expect(reply.ok).toBe(false);
  if (reply.ok) return;
  expect(reply.refusal.cause).toBe("Your session could not be read.");
  expect(reply.refusal.fix).toBe("Try again in a moment.");
});

test("an answer that is not an object is unreadable, not typed as a session @002-web @FR-010", async () => {
  const reply = await answerWith("not a session");
  expect(reply.ok).toBe(false);
});
