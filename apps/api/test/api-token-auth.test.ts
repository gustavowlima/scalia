// API token authentication, scope and lifecycle (spec 002-web FR-030, FR-043; 001 FR-004). In-memory store; the DB-gated
// counterpart is api-token-pg.test.ts.
import { describe, expect, test } from "bun:test";
import type { Exit } from "effect";
import { mockAudit } from "evlog";
import type { createAuth } from "@/auth";
import { NO_SECOND_FACTOR, panelAuthenticator } from "@/auth";
import { mintApiToken } from "@/auth/api-token";
import { authorizeProcedure, type Grant } from "@/authz/procedures";
import { hashApiToken } from "@/members/rules";
import {
  type AuthenticatorShape,
  type AuthRefusal,
  authenticateRequest,
  isRefusal,
  type Principal,
} from "@/rpc/ports";
import type { ApiTokenRecord, Store } from "@/rpc/store";
import { callAs, failureTag, seededStore, serve } from "./support/web-rpc";

const FUTURE = () => new Date(Date.now() + 30 * 86_400_000).toISOString();

// Stores a token the way apiToken.create does: only the hash is written. Returns the plain token for the caller.
const issue = async (store: Store, overrides: Partial<ApiTokenRecord> = {}) => {
  const token = mintApiToken();
  const record: ApiTokenRecord = {
    id: crypto.randomUUID(),
    name: "ci",
    scope: { scopeType: "project", scopeId: "prj_web" },
    role: "deployer",
    tokenHash: hashApiToken(token),
    expiresAt: FUTURE(),
    ownerUserId: "usr_owner",
    ...overrides,
  };
  await store.apiTokens.insert(record);
  return { token, id: record.id };
};

const refusalOf = (
  exit: Exit.Exit<unknown, unknown>,
): { _tag?: string; cause?: string; fix?: string } => {
  if (exit._tag !== "Failure") return {};
  const fail = exit.cause.reasons.find((r) => r._tag === "Fail") as
    | { error: { _tag?: string; cause?: string; fix?: string } }
    | undefined;
  return fail?.error ?? {};
};

// Counts which credential path an authenticator was asked: the bearer token or the browser cookie.
const countedReads = (base: AuthenticatorShape) => {
  const reads = { token: 0, cookie: 0 };
  const authenticator: AuthenticatorShape = {
    authenticate: async (token) => {
      reads.token += 1;
      return base.authenticate(token);
    },
    authenticateCookie: async (cookieHeader) => {
      reads.cookie += 1;
      return (await base.authenticateCookie?.(cookieHeader)) ?? null;
    },
  };
  return { authenticator, reads };
};

const SESSION_AT = new Date("2026-11-29T03:00:00.000Z");

// Stands in for Better Auth: a session cookie or bearer session token of usr_owner is a session, anything else is not.
const fakeAuth = {
  api: {
    getSession: async ({ headers }: { headers: Headers }) =>
      headers.get("authorization") === "Bearer sess-owner" ||
      headers.get("cookie")?.includes("session_token=live")
        ? // FR-002: every person has 2FA on; a session without it is refused (test below).
          {
            user: { id: "usr_owner", twoFactorEnabled: true },
            session: { id: "ses_1", createdAt: SESSION_AT },
          }
        : headers.get("authorization") === "Bearer sess-no-2fa"
          ? { user: { id: "usr_new" }, session: { id: "ses_2", createdAt: new Date() } }
          : null,
  },
} as unknown as ReturnType<typeof createAuth>;

describe("token authentication", () => {
  test("a session of a person without a second factor is refused with where to turn it on @FR-002", async () => {
    const panel = panelAuthenticator(await seededStore(), fakeAuth);
    expect(await panel.authenticate("sess-no-2fa")).toEqual(NO_SECOND_FACTOR);
  });

  test("a valid token resolves to its owner, with the token's role and scope @002-web @FR-030 @FR-043", async () => {
    const store = await seededStore();
    const { token } = await issue(store);
    const principal = (await panelAuthenticator(store, undefined).authenticate(token)) as Principal;
    expect(principal.userId).toBe("usr_owner");
    expect(principal.recentMfaAt).toBeNull();
    expect(principal.token).toEqual({
      role: "deployer",
      scope: { orgId: "org_acme", scopeType: "project", scopeId: "prj_web" },
    });
  });

  test("an expired token is refused with its cause and fix @001-FR-004", async () => {
    const store = await seededStore();
    const { token } = await issue(store, { expiresAt: new Date(Date.now() - 1000).toISOString() });
    const result = (await panelAuthenticator(store, undefined).authenticate(token)) as AuthRefusal;
    expect(isRefusal(result)).toBe(true);
    expect(result.cause).toContain("expired");
    expect(result.fix.length).toBeGreaterThan(0);
  });

  test("a revoked token is refused with its cause and fix @001-FR-004", async () => {
    const store = await seededStore();
    const { token, id } = await issue(store);
    await store.apiTokens.revoke(id, new Date().toISOString());
    const result = (await panelAuthenticator(store, undefined).authenticate(token)) as AuthRefusal;
    expect(isRefusal(result)).toBe(true);
    expect(result.cause).toContain("revoked");
    expect(result.fix.length).toBeGreaterThan(0);
  });

  test("a token is refused once its owner no longer holds a role that covers it @002-web @FR-043", async () => {
    const store = await seededStore();
    const { token } = await issue(store);
    // usr_owner is demoted to viewer; the deployer token it created may not outlive that.
    await store.members.put({
      id: "mem_owner",
      userId: "usr_owner",
      scopeType: "org",
      scopeId: "org_acme",
      role: "viewer",
    });
    const result = (await panelAuthenticator(store, undefined).authenticate(token)) as AuthRefusal;
    expect(isRefusal(result)).toBe(true);
    expect(result.cause).toContain("no longer covers");
  });

  test("a token without a recorded owner is refused, not guessed @002-web @FR-043", async () => {
    const store = await seededStore();
    const token = mintApiToken();
    await store.apiTokens.insert({
      id: crypto.randomUUID(),
      name: "ci",
      scope: { scopeType: "project", scopeId: "prj_web" },
      role: "deployer",
      tokenHash: hashApiToken(token),
      expiresAt: FUTURE(),
    });
    const result = (await panelAuthenticator(store, undefined).authenticate(token)) as AuthRefusal;
    expect(isRefusal(result)).toBe(true);
    expect(result.cause).toContain("no recorded owner");
  });

  test("an unknown credential is not a token, so the authenticator returns null", async () => {
    const store = await seededStore();
    expect(await panelAuthenticator(store, undefined).authenticate(mintApiToken())).toBeNull();
  });

  test("a session request keeps working: bearer session token and cookie @002-web", async () => {
    const store = await seededStore();
    const panel = panelAuthenticator(store, fakeAuth);
    // With 2FA on, the session's creation is when its second factor was checked (mfaAtOf).
    expect(await panel.authenticate("sess-owner")).toEqual({
      userId: "usr_owner",
      recentMfaAt: SESSION_AT,
    });
    expect(await panel.authenticateCookie?.("session_token=live")).toEqual({
      userId: "usr_owner",
      recentMfaAt: SESSION_AT,
    });
    expect(await panel.authenticate("sess-nobody")).toBeNull();
  });

  test("a bearer value that begins with cookie: is a token, never a session cookie @002-web @FR-043", async () => {
    const store = await seededStore();
    const bearer = "cookie:session_token=live";
    await store.apiTokens.insert({
      id: crypto.randomUUID(),
      name: "ci",
      scope: { scopeType: "project", scopeId: "prj_web" },
      role: "deployer",
      tokenHash: hashApiToken(bearer),
      expiresAt: FUTURE(),
      ownerUserId: "usr_owner",
    });
    const panel = panelAuthenticator(store, fakeAuth);
    // Routed as a bearer token: the stored token answers, with its own role and scope.
    const asBearer = (await authenticateRequest(panel, {
      authorization: `Bearer ${bearer}`,
    })) as Principal;
    expect(asBearer.token?.role).toBe("deployer");
    // The same text as a Cookie header is the browser session, which Better Auth resolves; no token is involved.
    const asCookie = (await authenticateRequest(panel, {
      cookie: "session_token=live",
    })) as Principal;
    expect(asCookie.userId).toBe("usr_owner");
    expect(asCookie.token).toBeUndefined();
  });

  test("a malformed bearer is refused even with a valid session cookie, and never reads the cookie @002-web @FR-030", async () => {
    const store = await seededStore();
    const panel = panelAuthenticator(store, fakeAuth);
    const cookie = "session_token=live";
    for (const authorization of ["Bearer a b", "Bearer "]) {
      const refused = (await authenticateRequest(panel, {
        authorization,
        cookie,
      })) as AuthRefusal;
      expect(isRefusal(refused)).toBe(true);
      expect(refused.cause).toContain("does not hold exactly one token");
      expect(refused.fix).toContain("Bearer <token>");
    }
    // A request with only a valid cookie still works: the session path is unchanged.
    const session = (await authenticateRequest(panel, { cookie })) as Principal;
    expect(session.userId).toBe("usr_owner");
  });

  test("every spelling of the bearer scheme selects the token, with its own role and scope, never the cookie @002-web @FR-030", async () => {
    const store = await seededStore();
    const { token } = await issue(store);
    const panel = panelAuthenticator(store, fakeAuth);
    for (const authorization of [
      `bearer ${token}`,
      `BEARER ${token}`,
      ` Bearer ${token}`,
      `Bearer\t${token}`,
    ]) {
      const principal = (await authenticateRequest(panel, {
        authorization,
        cookie: "session_token=live",
      })) as Principal;
      expect(principal.token?.role).toBe("deployer");
      expect(principal.token?.scope).toEqual({
        orgId: "org_acme",
        scopeType: "project",
        scopeId: "prj_web",
      });
    }
  });

  test("a malformed bearer of any case is refused with a cookie present, and never reads the cookie @002-web @FR-030", async () => {
    const store = await seededStore();
    const panel = panelAuthenticator(store, fakeAuth);
    for (const authorization of ["bearer a b", "BEARER ", "Bearer", "bEaReR\tx y", "BEARER\t"]) {
      const refused = (await authenticateRequest(panel, {
        authorization,
        cookie: "session_token=live",
      })) as AuthRefusal;
      expect(isRefusal(refused)).toBe(true);
      expect(refused.cause).toContain("does not hold exactly one token");
    }
  });

  test("a bearer scheme followed by a Unicode space is malformed: refused with a cookie present, and neither credential is read @002-web @FR-030", async () => {
    const store = await seededStore();
    const { token } = await issue(store);
    const { authenticator, reads } = countedReads(panelAuthenticator(store, fakeAuth));
    // U+00A0 is not a separator in the grammar (only space and tab are), so "Bearer" is followed by a non-separator.
    const refused = (await authenticateRequest(authenticator, {
      authorization: `Bearer ${token}`,
      cookie: "session_token=live",
    })) as AuthRefusal;
    expect(isRefusal(refused)).toBe(true);
    expect(refused.cause).toContain("does not hold exactly one token");
    expect(reads).toEqual({ token: 0, cookie: 0 });
  });

  test("the bearer grammar: each spelling reaches the token or falls to the cookie, as asserted, with a cookie present @002-web @FR-030", async () => {
    const store = await seededStore();
    const { token } = await issue(store);
    const cookie = "session_token=live";
    const cases: ReadonlyArray<{ authorization: string; path: "token" | "cookie" }> = [
      // Another auth scheme is not bearer: the cookie is the credential.
      { authorization: "Basic x", path: "cookie" },
      // "Bearertok" is one word, not the scheme "bearer" followed by a token: not bearer.
      { authorization: "Bearertok", path: "cookie" },
      // One or more spaces or tabs separate the scheme from the token: a double space reaches the token.
      { authorization: `Bearer  ${token}`, path: "token" },
      // Optional whitespace after the value is not part of it: a trailing space reaches the token.
      { authorization: `Bearer ${token} `, path: "token" },
      // An empty Authorization header is no credential: the cookie is the credential.
      { authorization: "", path: "cookie" },
    ];
    for (const { authorization, path } of cases) {
      const { authenticator, reads } = countedReads(panelAuthenticator(store, fakeAuth));
      const principal = (await authenticateRequest(authenticator, {
        authorization,
        cookie,
      })) as Principal;
      if (path === "token") {
        expect(principal.token?.role).toBe("deployer");
        expect(reads).toEqual({ token: 1, cookie: 0 });
      } else {
        expect(principal.userId).toBe("usr_owner");
        expect(principal.token).toBeUndefined();
        expect(reads).toEqual({ token: 0, cookie: 1 });
      }
    }
  });

  test("a deployer token sent with another bearer spelling and a session cookie is refused as the token, not run as the cookie owner @002-web @FR-043", async () => {
    const store = await seededStore();
    const { token } = await issue(store);
    const handlers = await serve(store, { authenticator: panelAuthenticator(store, fakeAuth) });
    try {
      for (const authorization of [`BEARER ${token}`, `bearer ${token}`, `Bearer\t${token}`]) {
        // The cookie owner (usr_owner, owner of org_acme) may create an environment; the token's deployer role may not.
        const refused = refusalOf(
          await callAs(
            handlers.url,
            token,
            "env.create",
            { projectId: "prj_web", name: "staging", kind: "standard" },
            { authorization, cookie: "session_token=live" },
          ),
        );
        expect(refused._tag).toBe("Forbidden");
        expect(refused.cause).toContain("not allowed");
      }
    } finally {
      await handlers.dispose();
    }
  });

  test("a malformed bearer over HTTP gets 401 with its cause, not the session of the cookie @002-web @FR-030", async () => {
    const store = await seededStore();
    const handlers = await serve(store, { authenticator: panelAuthenticator(store, fakeAuth) });
    try {
      const refused = await fetch(handlers.url, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: "Bearer a b",
          cookie: "session_token=live",
        },
        body: "[]",
      });
      expect(refused.status).toBe(401);
      expect(((await refused.json()) as { cause: string }).cause).toContain("exactly one token");
    } finally {
      await handlers.dispose();
    }
  });
});

describe("token scope in the authorization gate", () => {
  const projectGrant: Grant = { scopeType: "project", scopeId: "prj_web", role: "deployer" };
  const tokenScope = { orgId: "org_acme", scopeType: "project" as const, scopeId: "prj_web" };

  test("a project token is refused outside its project and at organization level @002-web @FR-004", () => {
    const grants = [projectGrant];
    const otherProject = authorizeProcedure(
      "env.list",
      { grants, tokenScope },
      { orgId: "org_acme", projectId: "prj_other" },
    );
    expect(otherProject?._tag).toBe("Forbidden");
    expect(otherProject?.cause).toContain("does not cover");
    const orgLevel = authorizeProcedure(
      "project.list",
      { grants, tokenScope },
      { orgId: "org_acme" },
    );
    expect(orgLevel?.cause).toContain("does not cover");
    expect(
      authorizeProcedure(
        "env.list",
        { grants, tokenScope },
        { orgId: "org_acme", projectId: "prj_web" },
      ),
    ).toBeNull();
  });

  test("a token of another organization is refused even for the same project id @002-web @FR-004", () => {
    const refusal = authorizeProcedure(
      "env.list",
      { grants: [projectGrant], tokenScope },
      { orgId: "org_other", projectId: "prj_web" },
    );
    expect(refusal?.cause).toContain("does not cover");
  });

  test("the token role is what the gate checks: a deployer token cannot manage environments @002-web", async () => {
    const store = await seededStore();
    const { token } = await issue(store);
    const handlers = await serve(store, { authenticator: panelAuthenticator(store, undefined) });
    try {
      const forbidden = refusalOf(
        await callAs(handlers.url, token, "env.create", {
          projectId: "prj_web",
          name: "staging",
          kind: "standard",
        }),
      );
      expect(forbidden._tag).toBe("Forbidden");
      expect(forbidden.cause).toContain("not allowed");
      const read = await callAs(handlers.url, token, "env.list", { projectId: "prj_web" });
      expect(read._tag).toBe("Success");
      const orgLevel = refusalOf(
        await callAs(handlers.url, token, "project.list", { orgId: "org_acme" }),
      );
      expect(orgLevel._tag).toBe("Forbidden");
      expect(orgLevel.cause).toContain("does not cover");
    } finally {
      await handlers.dispose();
    }
  });
});

describe("API token procedures over HTTP", () => {
  // "tok-owner" is a session of usr_owner (the fake session); every other bearer goes to the real token path.
  const withSession = (store: Store) => {
    const panel = panelAuthenticator(store, undefined);
    return {
      authenticate: async (credential: string) =>
        credential === "tok-owner"
          ? { userId: "usr_owner", recentMfaAt: null }
          : panel.authenticate(credential),
    };
  };

  // Bug api-token-idempotency: a retry with the same idempotencyKey made a second token with another secret. Only the hash is
  // kept, so the first secret cannot be returned again: the repeat is refused, naming the token the first request made.
  test("a repeated apiToken.create with the same key is refused, naming the token the first one made", async () => {
    const store = await seededStore();
    const handlers = await serve(store, { authenticator: withSession(store) });
    try {
      const request = {
        name: "ci",
        scopeType: "org",
        scopeId: "org_acme",
        role: "viewer",
        expiresAt: FUTURE(),
        idempotencyKey: "key-create-once",
      };
      const first = await callAs(handlers.url, "tok-owner", "apiToken.create", request);
      expect(first._tag).toBe("Success");
      const { id } = (first as unknown as { value: { id: string } }).value;
      const again = await callAs(handlers.url, "tok-owner", "apiToken.create", request);
      expect(failureTag(again)).toBe("DuplicateRequest");
      expect(JSON.stringify(again)).toContain(id);
      expect((await store.apiTokens.list()).filter((token) => token.name === "ci")).toHaveLength(1);
    } finally {
      await handlers.dispose();
    }
  });

  test("apiToken.create returns the plain token once; apiToken.list never returns it @002-web @FR-043", async () => {
    const store = await seededStore();
    const handlers = await serve(store, { authenticator: withSession(store) });
    try {
      const created = await callAs(handlers.url, "tok-owner", "apiToken.create", {
        name: "ci",
        scopeType: "org",
        scopeId: "org_acme",
        role: "viewer",
        expiresAt: FUTURE(),
      });
      expect(created._tag).toBe("Success");
      const { token, id } = (created as unknown as { value: { token: string; id: string } }).value;
      expect(token).toHaveLength(64);

      const listed = await callAs(handlers.url, "tok-owner", "apiToken.list", {});
      const body = JSON.stringify(listed);
      expect(body).not.toContain(token);
      expect(body).not.toContain("tokenHash");
      const entry = (
        listed as unknown as { value: Array<{ id: string; revoked?: boolean }> }
      ).value.find((t) => t.id === id);
      expect(entry?.revoked).toBe(false);

      // The plain token works as the credential it is.
      const member = await callAs(handlers.url, token, "member.list", {
        scope: "org",
        id: "org_acme",
      });
      expect(member._tag).toBe("Success");
    } finally {
      await handlers.dispose();
    }
  });

  test("apiToken.revoke is audited, and the next request with that token is refused with its cause @002-web @FR-043", async () => {
    const store = await seededStore();
    const { token, id } = await issue(store, {
      scope: { scopeType: "org", scopeId: "org_acme" },
      role: "viewer",
    });
    const handlers = await serve(store, { authenticator: withSession(store) });
    try {
      const captured = mockAudit();
      try {
        const revoked = await callAs(handlers.url, "tok-owner", "apiToken.revoke", { tokenId: id });
        expect(revoked._tag).toBe("Success");
        captured.assertAudit({ action: "apiToken.revoke", outcome: "success" });
      } finally {
        captured.restore();
      }

      const refused = await fetch(handlers.url, {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
        body: "[]",
      });
      expect(refused.status).toBe(401);
      const body = (await refused.json()) as { _tag: string; cause: string; fix: string };
      expect(body._tag).toBe("Unauthenticated");
      expect(body.cause).toContain("revoked");
      expect(body.fix.length).toBeGreaterThan(0);
    } finally {
      await handlers.dispose();
    }
  });

  test("revoking a token of another organization gets the same NotFound as an unknown id, and the attempt is audited @002-web @FR-047", async () => {
    const store = await seededStore();
    // usr_owner (tok-owner) holds no role on org_other, so the token of org_other must read as missing to it.
    const foreign = await issue(store, {
      scope: { scopeType: "org", scopeId: "org_other" },
      role: "viewer",
      ownerUserId: "usr_other",
    });
    const unknownId = crypto.randomUUID();
    const handlers = await serve(store, { authenticator: withSession(store) });
    try {
      const captured = mockAudit();
      let foreignRefusal: ReturnType<typeof refusalOf>;
      let unknownRefusal: ReturnType<typeof refusalOf>;
      try {
        foreignRefusal = refusalOf(
          await callAs(handlers.url, "tok-owner", "apiToken.revoke", { tokenId: foreign.id }),
        );
        unknownRefusal = refusalOf(
          await callAs(handlers.url, "tok-owner", "apiToken.revoke", { tokenId: unknownId }),
        );
        // The attempt is recorded in the foreign organization's chain: its tenant is org_other, not the caller's.
        captured.assertAudit({
          action: "apiToken.revoke",
          outcome: "denied",
          target: { type: "apiToken", id: foreign.id, tenantId: "org_other" },
        });
      } finally {
        captured.restore();
      }
      expect(foreignRefusal._tag).toBe("NotFound");
      expect(unknownRefusal._tag).toBe("NotFound");
      expect(foreignRefusal.cause).toBe(`apiToken "${foreign.id}" does not exist`);
      expect(unknownRefusal.cause).toBe(`apiToken "${unknownId}" does not exist`);
      expect(foreignRefusal.fix).toBe(unknownRefusal.fix);
      // The foreign token was not revoked.
      expect((await store.apiTokens.get(foreign.id))?.revokedAt).toBeUndefined();
    } finally {
      await handlers.dispose();
    }
  });

  test("a project token revoking a token of another organization gets the same NotFound as an unknown id, and the attempt is audited @002-web @FR-047", async () => {
    const store = await seededStore();
    // A project admin token on prj_web (org_acme) acts as a token caller, not as a session.
    const admin = await issue(store, { role: "admin" });
    const foreign = await issue(store, {
      scope: { scopeType: "org", scopeId: "org_other" },
      role: "viewer",
      ownerUserId: "usr_other",
    });
    const unknownId = crypto.randomUUID();
    const handlers = await serve(store, { authenticator: panelAuthenticator(store, undefined) });
    try {
      const captured = mockAudit();
      let foreignRefusal: ReturnType<typeof refusalOf>;
      let unknownRefusal: ReturnType<typeof refusalOf>;
      try {
        foreignRefusal = refusalOf(
          await callAs(handlers.url, admin.token, "apiToken.revoke", { tokenId: foreign.id }),
        );
        unknownRefusal = refusalOf(
          await callAs(handlers.url, admin.token, "apiToken.revoke", { tokenId: unknownId }),
        );
        captured.assertAudit({
          action: "apiToken.revoke",
          outcome: "denied",
          target: { type: "apiToken", id: foreign.id, tenantId: "org_other" },
        });
      } finally {
        captured.restore();
      }
      expect(foreignRefusal._tag).toBe("NotFound");
      expect(unknownRefusal._tag).toBe("NotFound");
      // The causes are equal once the id is removed: the foreign id is not told apart from a missing one.
      expect(foreignRefusal.cause?.replace(foreign.id, "<id>")).toBe(
        unknownRefusal.cause?.replace(unknownId, "<id>"),
      );
      expect(foreignRefusal.cause).not.toContain("org_other");
      expect(foreignRefusal.fix).toBe(unknownRefusal.fix);
      expect((await store.apiTokens.get(foreign.id))?.revokedAt).toBeUndefined();
    } finally {
      await handlers.dispose();
    }
  });

  test("a deployer token revoking another token of its own project gets the same NotFound as an unknown id, and the attempt is audited @002-web @FR-047", async () => {
    const store = await seededStore();
    // A deployer token cannot manage tokens; the other token is a viewer token of the same project (prj_web, org_acme).
    const deployer = await issue(store, { role: "deployer" });
    const sameProject = await issue(store, { role: "viewer" });
    const unknownId = crypto.randomUUID();
    const handlers = await serve(store, { authenticator: panelAuthenticator(store, undefined) });
    try {
      const captured = mockAudit();
      let existingRefusal: ReturnType<typeof refusalOf>;
      let unknownRefusal: ReturnType<typeof refusalOf>;
      try {
        existingRefusal = refusalOf(
          await callAs(handlers.url, deployer.token, "apiToken.revoke", {
            tokenId: sameProject.id,
          }),
        );
        unknownRefusal = refusalOf(
          await callAs(handlers.url, deployer.token, "apiToken.revoke", { tokenId: unknownId }),
        );
        // Only the existing id is audited: the unknown id answers at once, as before.
        captured.assertAudit({
          action: "apiToken.revoke",
          outcome: "denied",
          target: { type: "apiToken", id: sameProject.id, tenantId: "org_acme" },
        });
      } finally {
        captured.restore();
      }
      expect(existingRefusal._tag).toBe("NotFound");
      expect(unknownRefusal._tag).toBe("NotFound");
      expect(existingRefusal.cause?.replace(sameProject.id, "<id>")).toBe(
        unknownRefusal.cause?.replace(unknownId, "<id>"),
      );
      expect(existingRefusal.fix).toBe(unknownRefusal.fix);
      expect((await store.apiTokens.get(sameProject.id))?.revokedAt).toBeUndefined();
    } finally {
      await handlers.dispose();
    }
  });

  test("an expired token gets 401 with its cause over HTTP @001-FR-004", async () => {
    const store = await seededStore();
    const { token } = await issue(store, { expiresAt: new Date(Date.now() - 1000).toISOString() });
    const handlers = await serve(store, { authenticator: panelAuthenticator(store, undefined) });
    try {
      const refused = await fetch(handlers.url, {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
        body: "[]",
      });
      expect(refused.status).toBe(401);
      expect(((await refused.json()) as { cause: string }).cause).toContain("expired");
    } finally {
      await handlers.dispose();
    }
  });
});

describe("API token list, scope and expiry over HTTP", () => {
  const withSession = (store: Store) => {
    const panel = panelAuthenticator(store, undefined);
    return {
      authenticate: async (credential: string) =>
        credential === "tok-owner"
          ? { userId: "usr_owner", recentMfaAt: null }
          : panel.authenticate(credential),
    };
  };
  const idsOf = (listed: unknown) =>
    (listed as unknown as { value: Array<{ id: string }> }).value.map((t) => t.id);

  test("an organization owner sees the tokens of its projects, not those of another organization, and can revoke one from the list @002-web @FR-030", async () => {
    const store = await seededStore();
    const project = await issue(store);
    // A token of org_other (owned by its own owner, usr_other): usr_owner holds no role there, so it must stay out of the list.
    const foreign = await issue(store, {
      scope: { scopeType: "org", scopeId: "org_other" },
      role: "viewer",
      ownerUserId: "usr_other",
    });
    const handlers = await serve(store, { authenticator: withSession(store) });
    try {
      const listed = await callAs(handlers.url, "tok-owner", "apiToken.list", {});
      expect(idsOf(listed)).toContain(project.id);
      expect(idsOf(listed)).not.toContain(foreign.id);
      const revoked = await callAs(handlers.url, "tok-owner", "apiToken.revoke", {
        tokenId: project.id,
      });
      expect(revoked._tag).toBe("Success");
    } finally {
      await handlers.dispose();
    }
  });

  test("a project token lists its own project's tokens, not the organization's @002-web @FR-004", async () => {
    const store = await seededStore();
    // A project admin token (manage on prj_web), a viewer token on the same project, and an organization token.
    const admin = await issue(store, { role: "admin" });
    const sameProject = await issue(store, { role: "viewer" });
    const orgToken = await issue(store, {
      scope: { scopeType: "org", scopeId: "org_acme" },
      role: "admin",
    });
    const handlers = await serve(store, { authenticator: withSession(store) });
    try {
      const listed = await callAs(handlers.url, admin.token, "apiToken.list", {});
      expect(listed._tag).toBe("Success");
      const ids = idsOf(listed);
      expect(ids).toEqual(expect.arrayContaining([admin.id, sameProject.id]));
      expect(ids).not.toContain(orgToken.id);
    } finally {
      await handlers.dispose();
    }
  });

  test("a project token without manage lists nothing, and is not refused as out of scope", async () => {
    const store = await seededStore();
    const deployer = await issue(store, { role: "deployer" });
    const handlers = await serve(store, { authenticator: withSession(store) });
    try {
      const listed = await callAs(handlers.url, deployer.token, "apiToken.list", {});
      expect(listed._tag).toBe("Success");
      expect(idsOf(listed)).toEqual([]);
    } finally {
      await handlers.dispose();
    }
  });

  test("a deployer token cannot create a token of any role: manage is required, and the role cap applies on top of it @002-web @FR-043", async () => {
    const store = await seededStore();
    const deployer = await issue(store, {
      scope: { scopeType: "org", scopeId: "org_acme" },
      role: "deployer",
    });
    const handlers = await serve(store, { authenticator: withSession(store) });
    try {
      const refused = refusalOf(
        await callAs(handlers.url, deployer.token, "apiToken.create", {
          name: "ci",
          scopeType: "org",
          scopeId: "org_acme",
          role: "viewer",
          expiresAt: FUTURE(),
        }),
      );
      expect(refused._tag).toBe("Forbidden");
      expect(refused.cause).toContain("not allowed");
    } finally {
      await handlers.dispose();
    }
  });

  test("apiToken.create stores the requested instant, not a whole number of days @002-web @FR-043", async () => {
    const store = await seededStore();
    const handlers = await serve(store, { authenticator: withSession(store) });
    try {
      const requested = new Date(Date.now() + 10 * 86_400_000 + 3 * 3_600_000 + 123).toISOString();
      const created = await callAs(handlers.url, "tok-owner", "apiToken.create", {
        name: "ci",
        scopeType: "org",
        scopeId: "org_acme",
        role: "viewer",
        expiresAt: requested,
      });
      expect(created._tag).toBe("Success");
      const { id, expiresAt } = (created as unknown as { value: { id: string; expiresAt: string } })
        .value;
      expect(expiresAt).toBe(requested);
      const listed = (await callAs(handlers.url, "tok-owner", "apiToken.list", {})) as unknown as {
        value: Array<{ id: string; expiresAt: string }>;
      };
      expect(listed.value.find((t) => t.id === id)?.expiresAt).toBe(requested);
    } finally {
      await handlers.dispose();
    }
  });

  test("an expiry under one day is refused with its cause and fix @001-FR-004", async () => {
    const store = await seededStore();
    const handlers = await serve(store, { authenticator: withSession(store) });
    try {
      const refused = refusalOf(
        await callAs(handlers.url, "tok-owner", "apiToken.create", {
          name: "ci",
          scopeType: "org",
          scopeId: "org_acme",
          role: "viewer",
          expiresAt: new Date(Date.now() + 12 * 3_600_000).toISOString(),
        }),
      );
      expect(refused._tag).toBe("ExpiryRequired");
      expect(refused.cause).toContain("1 to 365 days");
      expect(refused.fix?.length ?? 0).toBeGreaterThan(0);
    } finally {
      await handlers.dispose();
    }
  });
});
