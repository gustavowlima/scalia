import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { createAuth, makeAuthDb } from "@/auth";

// Same guard as auth-cookie.test.ts: runs only against a database whose name ends in _test.
const url = process.env.SCALIA_DB_URL ?? "";
const hasDb = url !== "";
if (hasDb && !new URL(url).pathname.slice(1).endsWith("_test")) {
  throw new Error("SCALIA_DB_URL must point at a database whose name ends in _test");
}

describe.skipIf(!hasDb)("session guard", () => {
  const secret = crypto.randomUUID() + crypto.randomUUID();
  const password = "correct-horse-battery";
  let db: ReturnType<typeof makeAuthDb>;
  let auth: ReturnType<typeof createAuth>;
  beforeAll(() => {
    db = makeAuthDb(url);
    auth = createAuth({ db, secret, baseURL: "https://panel.test" });
  });
  afterAll(() => db.$client.close());

  const cookieOf = (headers: Headers | undefined) =>
    (headers?.get("set-cookie") ?? "").split(";")[0] ?? "";
  // The endpoint declares no body schema (session-guard.ts reads and checks sessionId itself), so its typed client
  // takes no body. This view names the body the endpoint reads.
  const revokeById = (input: { headers: Headers; body: { sessionId: string } }) =>
    (auth.api.revokeSessionById as unknown as (i: typeof input) => Promise<unknown>)(input);

  test("list-sessions never returns a session token @002-web @FR-003", async () => {
    const email = `${crypto.randomUUID()}@example.test`;
    const signed = await auth.api.signUpEmail({
      body: { email, password, name: "T" },
      returnHeaders: true,
    });
    const headers = new Headers({
      cookie: cookieOf(signed.headers),
      "sec-fetch-site": "same-origin",
    });
    const list = await auth.api.listSessions({ headers });
    expect(list.length).toBeGreaterThan(0);
    for (const session of list) {
      expect(session).not.toHaveProperty("token");
      expect(typeof session.id).toBe("string");
    }
  });

  test("get-session never returns the session token to a browser request @002-web @FR-003", async () => {
    const signed = await auth.api.signUpEmail({
      body: { email: `${crypto.randomUUID()}@example.test`, password, name: "G" },
      returnHeaders: true,
    });
    // The browser sends Sec-Fetch-Site on every request; the guard keys on it.
    const headers = new Headers({
      cookie: cookieOf(signed.headers),
      "sec-fetch-site": "same-origin",
    });
    const session = await auth.api.getSession({ headers });
    expect(session).not.toBeNull();
    expect(session?.session).not.toHaveProperty("token");
  });

  test("revoke by session id ends one of the caller's own sessions @002-web @FR-008", async () => {
    const email = `${crypto.randomUUID()}@example.test`;
    const first = await auth.api.signUpEmail({
      body: { email, password, name: "T" },
      returnHeaders: true,
    });
    const second = await auth.api.signInEmail({
      body: { email, password },
      returnHeaders: true,
    });
    const firstHeaders = new Headers({ cookie: cookieOf(first.headers) });
    const secondHeaders = new Headers({ cookie: cookieOf(second.headers) });
    const list = await auth.api.listSessions({ headers: firstHeaders });
    const secondId = (await auth.api.getSession({ headers: secondHeaders }))?.session.id ?? "";
    expect(secondId).not.toBe("");
    expect(list.map((s) => s.id)).toContain(secondId);

    await revokeById({ headers: firstHeaders, body: { sessionId: secondId } });

    expect(await auth.api.getSession({ headers: secondHeaders })).toBeNull();
    expect(await auth.api.getSession({ headers: firstHeaders })).not.toBeNull();
  });

  test("revoke by id refuses a session that is not the caller's @002-web @FR-008", async () => {
    const first = await auth.api.signUpEmail({
      body: { email: `${crypto.randomUUID()}@example.test`, password, name: "A" },
      returnHeaders: true,
    });
    const other = await auth.api.signUpEmail({
      body: { email: `${crypto.randomUUID()}@example.test`, password, name: "B" },
      returnHeaders: true,
    });
    const otherId =
      (await auth.api.getSession({ headers: new Headers({ cookie: cookieOf(other.headers) }) }))
        ?.session.id ?? "";
    expect(otherId).not.toBe("");
    const firstHeaders = new Headers({ cookie: cookieOf(first.headers) });
    await expect(
      revokeById({ headers: firstHeaders, body: { sessionId: otherId } }),
    ).rejects.toThrow();
    expect(
      await auth.api.getSession({ headers: new Headers({ cookie: cookieOf(other.headers) }) }),
    ).not.toBeNull();
  });
});
