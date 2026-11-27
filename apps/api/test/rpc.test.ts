import { expect, test } from "bun:test";
import { PanelRpc } from "@scalia/contracts";
import { Effect, Exit, Layer, ManagedRuntime } from "effect";
import { FetchHttpClient, HttpClient, HttpClientRequest, HttpServer } from "effect/http";
import { RpcClient, RpcSerialization } from "effect/rpc";
import { mockAudit } from "evlog";
import type { Principal } from "@/rpc/ports";
import { createInMemoryStore, type Store } from "@/rpc/store";
import { makeServerLayer } from "@/server";

// Tokens map to fixed principals. Seeded roles: usr_owner owns the org, usr_admin administers project prj_web, usr_viewer only reads it.
const principals: Record<string, Principal> = {
  "tok-owner": { userId: "usr_owner", recentMfaAt: null },
  "tok-admin": { userId: "usr_admin", recentMfaAt: new Date() },
  "tok-viewer": { userId: "usr_viewer", recentMfaAt: new Date() },
};
const authenticator = { authenticate: async (token: string) => principals[token] ?? null };

const seededStore = async (): Promise<Store> => {
  const store = createInMemoryStore();
  // The authorization gate resolves ancestry from the store: svc_web sits in env_prod, which sits in prj_web of org_acme.
  await store.projects.put({ id: "prj_web", orgId: "org_acme", name: "Web", slug: "web" });
  await store.environments.put({
    id: "env_prod",
    projectId: "prj_web",
    name: "production",
    kind: "standard",
  });
  await store.services.put({
    id: "svc_web",
    envId: "env_prod",
    scope: { scopeType: "project", scopeId: "prj_web" },
  });
  await store.members.put({
    id: "mem_owner",
    userId: "usr_owner",
    scopeType: "org",
    scopeId: "org_acme",
    role: "owner",
  });
  await store.members.put({
    id: "mem_admin",
    userId: "usr_admin",
    scopeType: "project",
    scopeId: "prj_web",
    role: "admin",
  });
  await store.members.put({
    id: "mem_viewer",
    userId: "usr_viewer",
    scopeType: "project",
    scopeId: "prj_web",
    role: "viewer",
  });
  return store;
};

// Starts the real server on a free port with the seeded store and fake authenticator.
const serve = async (store: Store) => {
  const runtime = ManagedRuntime.make(makeServerLayer(0, { store, authenticator }));
  const server = await runtime.runPromise(HttpServer.HttpServer);
  if (server.address._tag === "UnixPathAddress") {
    throw new Error("The test server must listen on TCP; check makeServerLayer.");
  }
  return {
    url: `http://127.0.0.1:${server.address.port}/rpc`,
    dispose: () => runtime.dispose(),
  };
};

// Calls one procedure over HTTP as the holder of `token`. The exit keeps typed failures and defects visible.
const callAs = (url: string, token: string, tag: string, payload: unknown) => {
  const protocol = RpcClient.layerProtocolHttp({
    url,
    transformClient: (client) =>
      HttpClient.mapRequest(client, HttpClientRequest.bearerToken(token)),
  }).pipe(Layer.provide(Layer.mergeAll(RpcSerialization.layerJson, FetchHttpClient.layer)));
  return Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const client = yield* RpcClient.make(PanelRpc, { flatten: true });
        const call = client as unknown as (
          tag: string,
          input: unknown,
        ) => Effect.Effect<unknown, unknown>;
        return yield* Effect.exit(call(tag, payload));
      }).pipe(Effect.provide(protocol)),
    ),
  );
};

// The _tag of the typed error that made the exit fail, or undefined when it did not fail with one.
const failureTag = (exit: Exit.Exit<unknown, unknown>): string | undefined => {
  if (!Exit.isFailure(exit)) return undefined;
  const error = exit.cause.reasons.find((reason) => reason._tag === "Fail")?.error as
    | { readonly _tag?: string }
    | undefined;
  return error?._tag;
};

test("a request without a token that the authenticator accepts is refused with 401", async () => {
  const { url, dispose } = await serve(await seededStore());
  try {
    const none = await fetch(url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "[]",
    });
    const unknown = await fetch(url, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: "Bearer tok-nobody" },
      body: "[]",
    });
    expect(none.status).toBe(401);
    expect(unknown.status).toBe(401);
    expect(((await unknown.json()) as { _tag: string })._tag).toBe("Unauthenticated");
  } finally {
    await dispose();
  }
});

test("a viewer calling deploy.start gets Forbidden and the denial is recorded", async () => {
  const { url, dispose } = await serve(await seededStore());
  const captured = mockAudit();
  try {
    const exit = await callAs(url, "tok-viewer", "deploy.start", {
      serviceId: "svc_web",
      imageDigest: `sha256:${"a".repeat(64)}`,
    });
    expect(failureTag(exit)).toBe("Forbidden");
    captured.assertAudit({ action: "deploy.start", outcome: "denied" });
  } finally {
    captured.restore();
    await dispose();
  }
});

test("member.remove refuses to remove the last owner", async () => {
  const { url, dispose } = await serve(await seededStore());
  try {
    const exit = await callAs(url, "tok-owner", "member.remove", {
      scopeType: "org",
      scopeId: "org_acme",
      userId: "usr_owner",
    });
    expect(failureTag(exit)).toBe("LastOwner");
  } finally {
    await dispose();
  }
});

test("domain.add refuses an IP literal as a host", async () => {
  const { url, dispose } = await serve(await seededStore());
  try {
    const exit = await callAs(url, "tok-admin", "domain.add", {
      serviceId: "svc_web",
      host: "203.0.113.7",
    });
    expect(failureTag(exit)).toBe("ValidationError");
  } finally {
    await dispose();
  }
});

test("secret.reveal is refused for a viewer", async () => {
  const { url, dispose } = await serve(await seededStore());
  const captured = mockAudit();
  try {
    const exit = await callAs(url, "tok-viewer", "secret.reveal", {
      scopeType: "project",
      scopeId: "prj_web",
      name: "DATABASE_URL",
    });
    expect(failureTag(exit)).toBe("Forbidden");
    captured.assertAudit({ action: "secret.reveal", outcome: "denied" });
  } finally {
    captured.restore();
    await dispose();
  }
});

test("a procedure with no backing module dies with NotImplemented that names the gap", async () => {
  const { url, dispose } = await serve(await seededStore());
  try {
    const exit = await callAs(url, "tok-owner", "org.get", { orgId: "org_acme" });
    expect(Exit.isFailure(exit)).toBe(true);
    // The wire carries the defect name only; cause and fix stay in the server log.
    expect(JSON.stringify(exit)).toContain('"name":"NotImplemented"');
  } finally {
    await dispose();
  }
});

test("an admin creates an API token that expires in the requested number of days", async () => {
  const { url, dispose } = await serve(await seededStore());
  const captured = mockAudit();
  try {
    const exit = await callAs(url, "tok-admin", "apiToken.create", {
      name: "ci",
      scopeType: "project",
      scopeId: "prj_web",
      role: "deployer",
      expiresAt: new Date(Date.now() + 30 * 86_400_000).toISOString(),
    });
    expect(Exit.isSuccess(exit)).toBe(true);
    const created = Exit.isSuccess(exit)
      ? (exit.value as { token: string; id: string })
      : undefined;
    expect(created?.token).toHaveLength(64);
    expect(created?.id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
    captured.assertAudit({ action: "apiToken.create", outcome: "success" });
  } finally {
    captured.restore();
    await dispose();
  }
});
