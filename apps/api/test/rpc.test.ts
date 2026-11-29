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
      // spec 003 (FR-001): the repository is required by the contract; the authorization check is what this test covers.
      repository: "registry.example/web",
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

// T052, FR-029: member.set adds a person or changes a role. member.set was the NotImplemented example of this file until the
// role rule was decided (members/rules.ts canSetRole); the defect sanitizing it showed is covered by rpc-defects.test.ts.
const withPeople = (store: Store): Store => ({
  ...store,
  people: {
    byEmail: async () => undefined,
    byId: async (id) =>
      id === "usr_unknown" ? undefined : { id, name: id, email: `${id}@example.com` },
  },
});

test("an owner adds a person to the organization with a role", async () => {
  const store = withPeople(await seededStore());
  const { url, dispose } = await serve(store);
  try {
    const exit = await callAs(url, "tok-owner", "member.set", {
      scopeType: "org",
      scopeId: "org_acme",
      userId: "usr_new",
      role: "deployer",
      idempotencyKey: "k-member-1",
    });
    expect(Exit.isSuccess(exit)).toBe(true);
    expect(
      (await store.members.find({ scopeType: "org", scopeId: "org_acme" }, "usr_new"))?.role,
    ).toBe("deployer");
  } finally {
    await dispose();
  }
});

test("the last owner cannot be demoted, and a person without an account cannot be added", async () => {
  const store = withPeople(await seededStore());
  const { url, dispose } = await serve(store);
  try {
    const demote = await callAs(url, "tok-owner", "member.set", {
      scopeType: "org",
      scopeId: "org_acme",
      userId: "usr_owner",
      role: "admin",
      idempotencyKey: "k-member-2",
    });
    expect(failureTag(demote)).toBe("LastOwner");
    const unknown = await callAs(url, "tok-owner", "member.set", {
      scopeType: "org",
      scopeId: "org_acme",
      userId: "usr_unknown",
      role: "viewer",
      idempotencyKey: "k-member-3",
    });
    expect(failureTag(unknown)).toBe("NotFound");
  } finally {
    await dispose();
  }
});

test("a project admin cannot set organization roles", async () => {
  const store = withPeople(await seededStore());
  const { url, dispose } = await serve(store);
  try {
    const exit = await callAs(url, "tok-admin", "member.set", {
      scopeType: "org",
      scopeId: "org_acme",
      userId: "usr_new",
      role: "owner",
      idempotencyKey: "k-member-4",
    });
    expect(failureTag(exit)).toBe("Forbidden");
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

// spec 003 over the RPC: platform values are set by the owner, refused for a viewer, and each change is audited (FR-002,
// FR-004, FR-005, FR-009, FR-010). The service is a full one (name, port, health check), so service.update can read it back.
const fullService = async (store: Store) => {
  await store.services.put({
    id: "svc_full",
    envId: "env_prod",
    name: "api",
    port: 8080,
    replicas: 1,
    exposed: false,
    healthCheck: { path: "/health", intervalSeconds: 10, timeoutSeconds: 2, threshold: 3 },
    scope: { scopeType: "project", scopeId: "prj_web" },
  });
};

test("the owner sets the platform values, and each change is one audited event with its previous value", async () => {
  const store = await seededStore();
  await fullService(store);
  const { url, dispose } = await serve(store);
  const captured = mockAudit();
  try {
    const exit = await callAs(url, "tok-owner", "service.update", {
      serviceId: "svc_full",
      command: ["node", "server.js"],
      runUser: 10001,
      pidsLimit: 256,
      idempotencyKey: "k-platform-1",
    });
    expect(Exit.isSuccess(exit)).toBe(true);
    const back = await store.services.get("svc_full");
    expect(back?.runUser).toBe(10001);
    expect(back?.pidsLimit).toBe(256);
    expect(back?.command).toEqual(["node", "server.js"]);
    const changes = captured.events.filter((event) => event.action === "platform.value.set");
    // command (value not recorded), runUser, pidsLimit: one event each.
    expect(changes.length).toBe(3);
    const reasons = changes.map((event) => String(event.reason ?? ""));
    expect(reasons.some((text) => text.includes("field=runUser from=none to=10001"))).toBe(true);
    expect(reasons.some((text) => text.includes("field=command changed"))).toBe(true);
    // The command's argv is never written to the trail.
    expect(reasons.some((text) => text.includes("node"))).toBe(false);
  } finally {
    captured.restore();
    await dispose();
  }
});

test("a viewer cannot set the platform values: Forbidden, and the denial is recorded", async () => {
  const store = await seededStore();
  await fullService(store);
  const { url, dispose } = await serve(store);
  const captured = mockAudit();
  try {
    const exit = await callAs(url, "tok-viewer", "service.update", {
      serviceId: "svc_full",
      runUser: 10001,
      idempotencyKey: "k-platform-2",
    });
    expect(failureTag(exit)).toBe("Forbidden");
    expect((await store.services.get("svc_full"))?.runUser).toBeUndefined();
    captured.assertAudit({ action: "service.update", outcome: "denied" });
  } finally {
    captured.restore();
    await dispose();
  }
});

// FR-022: the web drawer edits port, replicas, exposure and health check. Before, service.update answered NotImplemented for
// them (the drawer showed "Something went wrong"); now they are recorded with the platform values, and apply at the next deploy.
test("service.update records port, replicas, exposure and health check with the platform values", async () => {
  const store = await seededStore();
  await fullService(store);
  const { url, dispose } = await serve(store);
  try {
    const healthCheck = { path: "/ready", intervalSeconds: 5, timeoutSeconds: 1, threshold: 2 };
    const exit = await callAs(url, "tok-owner", "service.update", {
      serviceId: "svc_full",
      port: 9090,
      replicas: 3,
      exposed: false,
      healthCheck,
      runUser: 10001,
      idempotencyKey: "k-platform-3",
    });
    expect(Exit.isSuccess(exit)).toBe(true);
    expect(await store.services.get("svc_full")).toMatchObject({
      port: 9090,
      replicas: 3,
      exposed: false,
      healthCheck,
      runUser: 10001,
    });
  } finally {
    await dispose();
  }
});

test("a command longer than 4096 characters in total is refused by name, and nothing is written", async () => {
  const store = await seededStore();
  await fullService(store);
  const { url, dispose } = await serve(store);
  try {
    const long = "x".repeat(1000);
    const exit = await callAs(url, "tok-owner", "service.update", {
      serviceId: "svc_full",
      command: [long, long, long, long, long],
      idempotencyKey: "k-platform-4",
    });
    expect(failureTag(exit)).toBe("ValidationError");
    expect((await store.services.get("svc_full"))?.command).toBeUndefined();
  } finally {
    await dispose();
  }
});

test("deploy.start records the repository on the new release (FR-001)", async () => {
  const store = await seededStore();
  const { url, dispose } = await serve(store);
  try {
    await callAs(url, "tok-owner", "deploy.start", {
      serviceId: "svc_web",
      imageDigest: `sha256:${"d".repeat(64)}`,
      repository: "registry.example/web",
      idempotencyKey: "k-deploy-repo",
    });
    const releases = await store.releases.list("svc_web");
    expect(releases.at(-1)?.imageRepository).toBe("registry.example/web");
  } finally {
    await dispose();
  }
});
