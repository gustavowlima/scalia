import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { createAuth, makeAuthDb } from "@/auth";

// Runs only when a test database is configured. Refuses any database whose name does not end in _test.
const url = process.env.SCALIA_DB_URL ?? "";
const hasDb = url !== "";
if (hasDb && !new URL(url).pathname.slice(1).endsWith("_test")) {
  throw new Error(
    "SCALIA_DB_URL must point at a database whose name ends in _test; refusing to run",
  );
}

describe.skipIf(!hasDb)("better auth identity", () => {
  // The secret is random per run and never written anywhere.
  const secret = crypto.randomUUID() + crypto.randomUUID();
  let db: ReturnType<typeof makeAuthDb>;
  let auth: ReturnType<typeof createAuth>;

  beforeAll(() => {
    db = makeAuthDb(url);
    auth = createAuth({ db, secret, baseURL: "http://127.0.0.1:8080" });
  });

  afterAll(async () => {
    await db.$client.close();
  });

  // Each test signs up a fresh user, so runs do not collide on unique columns.
  const signUp = async () => {
    const email = `${crypto.randomUUID()}@example.test`;
    const { headers, response } = await auth.api.signUpEmail({
      body: { email, password: "correct-horse-battery", name: "Test user" },
      returnHeaders: true,
    });
    const token = headers.get("set-auth-token");
    if (token === null)
      throw new Error("sign-up returned no bearer token; check the bearer plugin");
    return {
      user: response.user,
      headers: new Headers({ authorization: `Bearer ${token}` }),
    };
  };

  test("sign-up creates a user", async () => {
    const { user } = await signUp();
    const rows = await db.$client`select email from "user" where id = ${user.id}`;
    expect(rows.length).toBe(1);
    expect(rows[0]?.email).toBe(user.email);
  });

  test("the organization creator is listed as owner", async () => {
    const { user, headers } = await signUp();
    const slug = `org-${crypto.randomUUID().slice(0, 8)}`;
    const org = await auth.api.createOrganization({
      body: { name: "Test org", slug },
      headers,
    });

    const { members } = await auth.api.listMembers({
      query: { organizationId: org.id },
      headers,
    });
    expect(members).toEqual(
      expect.arrayContaining([expect.objectContaining({ userId: user.id, role: "owner" })]),
    );
  });

  test("an API key is created with an expiry and verifies while it is current", async () => {
    const { headers } = await signUp();
    const created = await auth.api.createApiKey({
      body: { name: "ci", expiresIn: 60 * 60 * 24 * 30 },
      headers,
    });

    const [row] = await db.$client`select expires_at from apikey where id = ${created.id}`;
    expect(row?.expires_at).not.toBeNull();
    expect(await auth.api.verifyApiKey({ body: { key: created.key } })).toMatchObject({
      valid: true,
    });
  });

  test("an API key created without an expiry still gets the default expiry", async () => {
    const { headers } = await signUp();
    const created = await auth.api.createApiKey({ body: { name: "default" }, headers });

    const [row] = await db.$client`select expires_at from apikey where id = ${created.id}`;
    expect(row?.expires_at).not.toBeNull();
  });

  test("an expired API key is refused and removed", async () => {
    const { headers } = await signUp();
    const created = await auth.api.createApiKey({
      body: { name: "stale", expiresIn: 60 * 60 * 24 * 30 },
      headers,
    });
    await db.$client`update apikey set expires_at = '2000-01-01T00:00:00Z' where id = ${created.id}`;

    const result = await auth.api.verifyApiKey({ body: { key: created.key } });

    expect(result).toMatchObject({ valid: false, error: { code: "KEY_EXPIRED" } });
    const rows = await db.$client`select id from apikey where id = ${created.id}`;
    expect(rows.length).toBe(0);
  });

  test("the device authorization endpoint returns a device code", async () => {
    const device = await auth.api.deviceCode({ body: { client_id: "scalia-cli" } });
    expect(device.device_code).toEqual(expect.any(String));
    expect(device.user_code).toEqual(expect.any(String));
  });
});
