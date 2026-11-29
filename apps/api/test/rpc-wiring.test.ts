import { expect, test } from "bun:test";
import { PanelRpc } from "@scalia/contracts";
import { Effect, Exit, Layer, ManagedRuntime } from "effect";
import { FetchHttpClient, Headers, HttpClient, HttpClientRequest, HttpServer } from "effect/http";
import { RpcClient, RpcSerialization } from "effect/rpc";
import { mockAudit } from "evlog";
import type { ProcedureTag } from "@/authz/procedures";
import { authorizeProcedure } from "@/authz/procedures";
import { buildHandlers, defaultPorts } from "@/rpc/handlers";
import type { Principal } from "@/rpc/ports";
import { createInMemoryStore, type Store } from "@/rpc/store";
import { makeServerLayer } from "@/server";

// Tokens map to fixed principals. usr_owner owns org_acme; usr_orgviewer only reads it.
const principals: Record<string, Principal> = {
  "tok-owner": { userId: "usr_owner", recentMfaAt: null },
  "tok-orgviewer": { userId: "usr_orgviewer", recentMfaAt: null },
};
const authenticator = { authenticate: async (token: string) => principals[token] ?? null };

const seededStore = async (): Promise<Store> => {
  const store = createInMemoryStore();
  await store.members.put({
    id: "mem_owner",
    userId: "usr_owner",
    scopeType: "org",
    scopeId: "org_acme",
    role: "owner",
  });
  await store.members.put({
    id: "mem_orgviewer",
    userId: "usr_orgviewer",
    scopeType: "org",
    scopeId: "org_acme",
    role: "viewer",
  });
  await store.projects.put({ id: "prj_web", orgId: "org_acme", name: "Web", slug: "web" });
  await store.environments.put({
    id: "env_prod",
    projectId: "prj_web",
    name: "production",
    kind: "standard",
  });
  return store;
};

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

// The typed error that made the exit fail, or undefined when it did not fail with one.
type Failure = {
  readonly _tag?: string;
  readonly cause?: string;
  readonly fix?: string;
  readonly field?: string;
};
const failureOf = (exit: Exit.Exit<unknown, unknown>): Failure | undefined => {
  if (!Exit.isFailure(exit)) return undefined;
  return exit.cause.reasons.find((reason) => reason._tag === "Fail")?.error as Failure | undefined;
};

test("a viewer calling project.create gets Forbidden and the denial is recorded", async () => {
  const { url, dispose } = await serve(await seededStore());
  const captured = mockAudit();
  try {
    const exit = await callAs(url, "tok-orgviewer", "project.create", {
      orgId: "org_acme",
      name: "Shop",
      slug: "shop",
    });
    expect(failureOf(exit)?._tag).toBe("Forbidden");
    captured.assertAudit({ action: "project.create", outcome: "denied" });
  } finally {
    captured.restore();
    await dispose();
  }
});

test("a project name the rules refuse returns ValidationError with cause and fix", async () => {
  const { url, dispose } = await serve(await seededStore());
  try {
    const exit = await callAs(url, "tok-owner", "project.create", {
      orgId: "org_acme",
      name: "bad\tname",
      slug: "shop",
    });
    const failure = failureOf(exit);
    expect(failure?._tag).toBe("ValidationError");
    expect(failure?.field).toBe("name");
    expect(failure?.cause?.length).toBeGreaterThan(0);
    expect(failure?.fix?.length).toBeGreaterThan(0);
  } finally {
    await dispose();
  }
});

// Calls the handler itself. The wire decodes the payload first, so a bad slug never reaches the rules over RPC.
test("project.create with an invalid slug returns the ValidationError with cause and fix", async () => {
  const handlers = buildHandlers(await seededStore(), { ...defaultPorts, authenticator });
  // Only headers are read by the gate; the rest of the RPC options (client, span, rpc) are not used here.
  const options = {
    headers: Headers.fromInput({ authorization: "Bearer tok-owner" }),
  } as unknown as Parameters<(typeof handlers)["project.create"]>[1];
  const exit = await Effect.runPromiseExit(
    handlers["project.create"]({ orgId: "org_acme", name: "Shop", slug: "Bad_Slug" }, options),
  );
  const failure = failureOf(exit);
  expect(failure?._tag).toBe("ValidationError");
  expect(failure?.field).toBe("slug");
  expect(failure?.cause).toContain("Bad_Slug");
  expect(failure?.fix?.length).toBeGreaterThan(0);
});

test("a duplicate environment name returns Conflict", async () => {
  const { url, dispose } = await serve(await seededStore());
  try {
    const exit = await callAs(url, "tok-owner", "env.create", {
      projectId: "prj_web",
      name: "production",
      kind: "standard",
    });
    expect(failureOf(exit)?._tag).toBe("Conflict");
  } finally {
    await dispose();
  }
});

test("a registration token is returned once and the store holds only its hash", async () => {
  const store = await seededStore();
  const { url, dispose } = await serve(store);
  try {
    const exit = await callAs(url, "tok-owner", "vm.createRegistrationToken", {
      orgId: "org_acme",
      roles: ["worker"],
      expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
    });
    expect(Exit.isSuccess(exit)).toBe(true);
    const issued = Exit.isSuccess(exit) ? (exit.value as { token: string }) : undefined;
    expect(issued?.token).toMatch(/^[0-9a-f]{64}$/);
    const token = issued?.token ?? "";
    const records = await store.registrationTokens.list();
    expect(records).toHaveLength(1);
    expect(records[0]?.tokenHash).toBe(new Bun.CryptoHasher("sha256").update(token).digest("hex"));
    expect(JSON.stringify(records)).not.toContain(token);
  } finally {
    await dispose();
  }
});

test("a procedure with no authorization entry is refused", () => {
  const unknown = "not.a.procedure" as ProcedureTag;
  const refusal = authorizeProcedure(unknown, { grants: [] }, { orgId: "org_acme" });
  expect(refusal?._tag).toBe("Forbidden");
  expect(refusal?.cause).toContain("not.a.procedure");
});

test("the create chain runs: project, then environment, then service", async () => {
  const { url, dispose } = await serve(await seededStore());
  try {
    const project = await callAs(url, "tok-owner", "project.create", {
      orgId: "org_acme",
      name: "Shop",
      slug: "shop",
    });
    expect(Exit.isSuccess(project)).toBe(true);
    const projectId = (Exit.isSuccess(project) ? (project.value as { id: string }) : undefined)?.id;
    const env = await callAs(url, "tok-owner", "env.create", {
      projectId,
      name: "staging",
      kind: "standard",
    });
    expect(Exit.isSuccess(env)).toBe(true);
    const envId = (Exit.isSuccess(env) ? (env.value as { id: string }) : undefined)?.id;
    const service = await callAs(url, "tok-owner", "service.create", {
      envId,
      name: "api",
      port: 8080,
      replicas: 2,
      exposed: true,
      healthCheck: { path: "/healthz", intervalSeconds: 10, timeoutSeconds: 2, threshold: 3 },
    });
    expect(Exit.isSuccess(service)).toBe(true);
  } finally {
    await dispose();
  }
});

const serviceCreatePayload = {
  envId: "env_prod",
  name: "api",
  port: 8080,
  replicas: 2,
  exposed: true,
  healthCheck: { path: "/healthz", intervalSeconds: 10, timeoutSeconds: 2, threshold: 3 },
};

test("service.create with resourceClass large returns the class and stores it", async () => {
  const store = await seededStore();
  const { url, dispose } = await serve(store);
  try {
    const exit = await callAs(url, "tok-owner", "service.create", {
      ...serviceCreatePayload,
      resourceClass: "large",
    });
    expect(Exit.isSuccess(exit)).toBe(true);
    const created = Exit.isSuccess(exit)
      ? (exit.value as { id: string; resourceClass: string })
      : undefined;
    expect(created?.resourceClass).toBe("large");
    expect((await store.services.get(created?.id ?? ""))?.resourceClass).toBe("large");
  } finally {
    await dispose();
  }
});

test("service.create without resourceClass stores the proposed default, small", async () => {
  const { url, dispose } = await serve(await seededStore());
  try {
    const exit = await callAs(url, "tok-owner", "service.create", serviceCreatePayload);
    expect(Exit.isSuccess(exit)).toBe(true);
    const created = Exit.isSuccess(exit) ? (exit.value as { resourceClass: string }) : undefined;
    expect(created?.resourceClass).toBe("small");
  } finally {
    await dispose();
  }
});

test("service.create with custom out of bounds returns ValidationError naming the field, with cause and fix", async () => {
  const { url, dispose } = await serve(await seededStore());
  try {
    const exit = await callAs(url, "tok-owner", "service.create", {
      ...serviceCreatePayload,
      resourceClass: "custom",
      cpuMillicores: 5000,
      memoryMb: 512,
    });
    const failure = failureOf(exit);
    expect(failure?._tag).toBe("ValidationError");
    expect(failure?.field).toBe("cpuMillicores");
    expect(failure?.cause?.length).toBeGreaterThan(0);
    expect(failure?.fix?.length).toBeGreaterThan(0);
  } finally {
    await dispose();
  }
});

// Bug (assessed 2026-11-28, sc004 run): an environment's pair index (environment.subnet_alloc) was never assigned, so every
// replica placed in a new environment was refused ("has no subnet allocation"). Each environment takes a distinct index.
test("each environment created takes its own pair index on the VMs' blocks", async () => {
  const store = await seededStore();
  const { url, dispose } = await serve(store);
  try {
    const first = await callAs(url, "tok-owner", "env.create", {
      projectId: "prj_web",
      name: "staging",
      kind: "standard",
    });
    const second = await callAs(url, "tok-owner", "env.create", {
      projectId: "prj_web",
      name: "qa",
      kind: "standard",
    });
    const idOf = (exit: typeof first) =>
      Exit.isSuccess(exit) ? (exit.value as { id: string }).id : "";
    const a = await store.environments.get(idOf(first));
    const b = await store.environments.get(idOf(second));
    expect(typeof a?.subnetAlloc).toBe("number");
    expect(typeof b?.subnetAlloc).toBe("number");
    expect(a?.subnetAlloc).not.toBe(b?.subnetAlloc);
  } finally {
    await dispose();
  }
});
