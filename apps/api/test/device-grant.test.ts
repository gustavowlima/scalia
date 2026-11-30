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

describe.skipIf(!hasDb)("CLI sign-in request: device name and time (T049)", () => {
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

  const signedIn = async () => {
    const email = `${crypto.randomUUID()}@example.test`;
    const { headers, response } = await auth.api.signUpEmail({
      body: { email, password: "correct-horse-battery", name: "Test user" },
      returnHeaders: true,
    });
    const token = headers.get("set-auth-token");
    if (token === null) throw new Error("sign-up returned no bearer token");
    return { user: response.user, headers: new Headers({ authorization: `Bearer ${token}` }) };
  };

  // @002-web @FR-020: the request stores the name and the time, and the owner sees both on the approval page.
  test("the device name and request time are stored with the code and shown to its owner @002-web @FR-020", async () => {
    const { headers } = await signedIn();
    const before = Date.now();
    const device = await auth.api.deviceCode({
      body: { client_id: "scalia-cli", device_name: "Work laptop" },
    });
    const rows = await db.$client`
      select device_name, requested_at from device_code where user_code = ${device.user_code}`;
    expect(rows[0]?.device_name).toBe("Work laptop");
    expect(new Date(rows[0]?.requested_at).getTime()).toBeGreaterThanOrEqual(before - 1000);

    const verified = await auth.api.deviceVerify({
      query: { user_code: device.user_code },
      headers,
    });
    expect(verified.deviceName).toBe("Work laptop");
    expect(verified.requestedAt).toEqual(expect.any(String));
  });

  test("a request without a name is still accepted, with the name null @002-web @FR-020", async () => {
    const { headers } = await signedIn();
    const device = await auth.api.deviceCode({ body: { client_id: "scalia-cli" } });
    const verified = await auth.api.deviceVerify({
      query: { user_code: device.user_code },
      headers,
    });
    expect(verified.deviceName).toBeNull();
    expect(verified.requestedAt).toEqual(expect.any(String));
  });

  test("the name is never shown to another person, and a blank name is refused @002-web @FR-020", async () => {
    const owner = await signedIn();
    const other = await signedIn();
    const device = await auth.api.deviceCode({
      body: { client_id: "scalia-cli", device_name: "Work laptop" },
    });
    const first = await auth.api.deviceVerify({
      query: { user_code: device.user_code },
      headers: owner.headers,
    });
    expect(first.deviceName).toBe("Work laptop");
    const second = await auth.api.deviceVerify({
      query: { user_code: device.user_code },
      headers: other.headers,
    });
    expect(second).not.toHaveProperty("deviceName");

    const blank = await auth.api
      .deviceCode({ body: { client_id: "scalia-cli", device_name: "   " } })
      .then(
        () => "accepted",
        () => "refused",
      );
    expect(blank).toBe("refused");
  });

  // @002-web S02: a person with no role in any organization sees it on the verification and cannot approve the code.
  test("a person without an organization is told so and cannot approve the code @002-web @FR-020", async () => {
    const { headers } = await signedIn();
    const device = await auth.api.deviceCode({ body: { client_id: "scalia-cli" } });
    const verified = await auth.api.deviceVerify({
      query: { user_code: device.user_code },
      headers,
    });
    expect(verified).toMatchObject({ organizationAccess: false });

    const refusal = await auth.api
      .deviceApprove({ body: { userCode: device.user_code }, headers })
      .then(
        () => undefined,
        (error: { body?: { code?: string } }) => error.body?.code,
      );
    expect(refusal).toBe("NO_ORGANIZATION");
    const rows =
      await db.$client`select status from device_code where user_code = ${device.user_code}`;
    expect(rows[0]?.status).toBe("pending");
  });

  test("a member of an organization can approve the code @002-web @FR-020", async () => {
    const { headers } = await signedIn();
    const slug = `org-${crypto.randomUUID()}`;
    await auth.api.createOrganization({ body: { name: slug, slug }, headers });
    const device = await auth.api.deviceCode({ body: { client_id: "scalia-cli" } });
    const verified = await auth.api.deviceVerify({
      query: { user_code: device.user_code },
      headers,
    });
    expect(verified).toMatchObject({ organizationAccess: true });
    const approved = await auth.api.deviceApprove({
      body: { userCode: device.user_code },
      headers,
    });
    expect(approved).toEqual({ success: true });
  });
});
