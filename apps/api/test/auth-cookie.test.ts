import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { createAuth, makeAuthDb } from "@/auth";

// Same guard as auth.test.ts: runs only against a database whose name ends in _test.
const url = process.env.SCALIA_DB_URL ?? "";
const hasDb = url !== "";
if (hasDb && !new URL(url).pathname.slice(1).endsWith("_test")) {
  throw new Error("SCALIA_DB_URL must point at a database whose name ends in _test");
}

describe.skipIf(!hasDb)("browser session cookie", () => {
  const secret = crypto.randomUUID() + crypto.randomUUID();
  let db: ReturnType<typeof makeAuthDb>;
  let auth: ReturnType<typeof createAuth>;
  beforeAll(() => {
    db = makeAuthDb(url);
    auth = createAuth({ db, secret, baseURL: "https://panel.test" });
  });
  afterAll(() => db.$client.close());

  const signUp = () =>
    auth.api.signUpEmail({
      body: {
        email: `${crypto.randomUUID()}@example.test`,
        password: "correct-horse-battery",
        name: "T",
      },
      returnHeaders: true,
    });

  test("the session cookie is HttpOnly, Secure and SameSite=Strict @002-web @FR-003", async () => {
    const { headers } = await signUp();
    const cookie = headers.get("set-cookie") ?? "";
    expect(cookie).toContain("HttpOnly");
    expect(cookie).toContain("Secure");
    expect(cookie).toMatch(/SameSite=Strict/i);
  });

  test("signing out invalidates the session on the server @002-web @FR-008", async () => {
    const { headers } = await signUp();
    const cookie = (headers.get("set-cookie") ?? "").split(";")[0] ?? "";
    const reqHeaders = new Headers({ cookie });
    expect(await auth.api.getSession({ headers: reqHeaders })).not.toBeNull();
    await auth.api.signOut({ headers: reqHeaders });
    expect(await auth.api.getSession({ headers: reqHeaders })).toBeNull();
  });
});
