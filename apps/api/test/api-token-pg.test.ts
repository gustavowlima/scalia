// API tokens against Postgres (spec 002-web FR-030, FR-043; 001 FR-004). Runs only when SCALIA_DB_URL is set, and only on a
// database whose name ends in _test (the same guard as pg-store.test.ts).
import { describe, expect, test } from "bun:test";
import { createAuth, makeAuthDb, panelAuthenticator } from "@/auth";
import { mintApiToken } from "@/auth/api-token";
import { hashApiToken } from "@/members/rules";
import { createPostgresStore } from "@/rpc/pg-store";
import { type AuthRefusal, authenticateRequest, isRefusal } from "@/rpc/ports";
import type { ApiTokenRecord, Store } from "@/rpc/store";

const url = process.env.SCALIA_DB_URL ?? "";
const hasDb = url !== "";
if (hasDb && !new URL(url).pathname.slice(1).endsWith("_test")) {
  throw new Error(
    "SCALIA_DB_URL must point at a database whose name ends in _test; refusing to run",
  );
}

describe.skipIf(!hasDb)("postgres API tokens", () => {
  const store: Store = createPostgresStore();

  // Each test inserts a fresh token; only its hash reaches the store.
  const issue = async (overrides: Partial<ApiTokenRecord> = {}) => {
    const token = mintApiToken();
    const record: ApiTokenRecord = {
      id: crypto.randomUUID(),
      name: "ci",
      scope: { scopeType: "org", scopeId: crypto.randomUUID() },
      role: "viewer",
      tokenHash: hashApiToken(token),
      expiresAt: new Date(Date.now() + 86_400_000).toISOString(),
      ownerUserId: `usr_${crypto.randomUUID().slice(0, 8)}`,
      ...overrides,
    };
    await store.apiTokens.insert(record);
    return { token, record };
  };

  test("a token is found by the hash of the plain token, and the store holds no plain token @002-web @FR-043", async () => {
    const { token, record } = await issue();
    const found = await store.apiTokens.byHash(hashApiToken(token));
    expect(found?.id).toBe(record.id);
    expect(found?.tokenHash).toBe(hashApiToken(token));
    expect(found?.tokenHash).not.toBe(token);
    expect(await store.apiTokens.byHash(hashApiToken(mintApiToken()))).toBeUndefined();
  });

  test("revoke writes revokedAt; the token stays in the list, marked revoked @002-web @FR-030", async () => {
    const { record } = await issue();
    const revokedAt = new Date().toISOString();
    await store.apiTokens.revoke(record.id, revokedAt);
    expect((await store.apiTokens.get(record.id))?.revokedAt).toBe(revokedAt);
    const listed = (await store.apiTokens.list()).find((t) => t.id === record.id);
    expect(listed?.revokedAt).toBe(revokedAt);
  });

  test("the authenticator refuses a revoked token read from Postgres, with its cause @001-FR-004", async () => {
    const { token, record } = await issue();
    await store.apiTokens.revoke(record.id, new Date().toISOString());
    const result = (await panelAuthenticator(store, undefined).authenticate(token)) as AuthRefusal;
    expect(isRefusal(result)).toBe(true);
    expect(result.cause).toContain("revoked");
  });

  // A Better Auth API key is a second credential that /rpc must not accept: the panel reads only Authorization (token, then
  // session) and Cookie, and the apiKey plugin never makes a key a session (enableSessionForAPIKeys stays off).
  test("a Better Auth API key reaches /rpc as neither a token nor a session @002-web @FR-043", async () => {
    const db = makeAuthDb(url);
    try {
      const auth = createAuth({
        db,
        secret: crypto.randomUUID() + crypto.randomUUID(),
        baseURL: "http://127.0.0.1:8080",
      });
      const { headers } = await auth.api.signUpEmail({
        body: {
          email: `${crypto.randomUUID()}@example.test`,
          password: "correct-horse-battery",
          name: "Test user",
        },
        returnHeaders: true,
      });
      const sessionToken = headers.get("set-auth-token");
      if (sessionToken === null) throw new Error("sign-up returned no bearer token");
      const created = await auth.api.createApiKey({
        body: { name: "ci", expiresIn: 60 * 60 * 24 * 30 },
        headers: new Headers({ authorization: `Bearer ${sessionToken}` }),
      });

      const panel = panelAuthenticator(store, auth);
      expect(await panel.authenticate(created.key)).toBeNull();
      expect(
        await authenticateRequest(panel, { authorization: `Bearer ${created.key}` }),
      ).toBeNull();
      expect(await authenticateRequest(panel, { "x-api-key": created.key })).toBeNull();
    } finally {
      await db.$client.close();
    }
  });
});
