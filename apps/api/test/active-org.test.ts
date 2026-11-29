import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { createAuth, makeAuthDb } from "@/auth";

// Same guard as auth-cookie.test.ts: runs only against a database whose name ends in _test.
const url = process.env.SCALIA_DB_URL ?? "";
const hasDb = url !== "";
if (hasDb && !new URL(url).pathname.slice(1).endsWith("_test")) {
  throw new Error("SCALIA_DB_URL must point at a database whose name ends in _test");
}

describe.skipIf(!hasDb)("active organization on sign-in", () => {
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

  test("a person in exactly one organization is signed in with it active @002-web @FR-001", async () => {
    const email = `${crypto.randomUUID()}@example.test`;
    const first = await auth.api.signUpEmail({
      body: { email, password, name: "T" },
      returnHeaders: true,
    });
    const firstHeaders = new Headers({ cookie: cookieOf(first.headers) });
    const org = await auth.api.createOrganization({
      headers: firstHeaders,
      body: { name: "Single Org", slug: `single-${crypto.randomUUID().slice(0, 8)}` },
    });
    const signedIn = await auth.api.signInEmail({ body: { email, password }, returnHeaders: true });
    const session = await auth.api.getSession({
      headers: new Headers({ cookie: cookieOf(signedIn.headers) }),
    });
    expect(session?.session.activeOrganizationId).toBe(org.id);
  });

  test("a person in no organization has no active organization @002-web @FR-001", async () => {
    const email = `${crypto.randomUUID()}@example.test`;
    const signed = await auth.api.signUpEmail({
      body: { email, password, name: "N" },
      returnHeaders: true,
    });
    const session = await auth.api.getSession({
      headers: new Headers({ cookie: cookieOf(signed.headers) }),
    });
    expect(session?.session.activeOrganizationId ?? null).toBeNull();
  });
});
