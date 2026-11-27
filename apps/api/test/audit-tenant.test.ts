import { expect, test } from "bun:test";
import { PanelRpc } from "@scalia/contracts";
import { Effect, Exit, Layer, ManagedRuntime } from "effect";
import { FetchHttpClient, HttpClient, HttpClientRequest, HttpServer } from "effect/http";
import { RpcClient, RpcSerialization } from "effect/rpc";
import type { DrainContext } from "evlog";
import { buildAuditFields } from "evlog";
import {
  createAuditDrain,
  createInMemoryChainState,
  createTenantAuditDrain,
} from "@/audit/pipeline";
import { recordsOfOrg, verifyChain } from "@/audit/query";
import { tenantOf } from "@/audit/tenant";
import type { Principal } from "@/rpc/ports";
import { createInMemoryStore, type Store } from "@/rpc/store";
import { makeServerLayer } from "@/server";

// Regression: records carried no organization, so audit.query returned every organization's events.
const principals: Record<string, Principal> = {
  "tok-owner": { userId: "usr_owner", recentMfaAt: null },
};
const authenticator = { authenticate: async (token: string) => principals[token] ?? null };

const eventFor = (n: number, orgId: string | undefined): DrainContext => ({
  event: {
    timestamp: `2026-11-27T12:00:0${n}Z`,
    level: "info",
    service: "scalia-api",
    environment: "test",
    audit: buildAuditFields({
      action: "project.create",
      actor: { type: "user", id: "usr_x" },
      target:
        orgId === undefined
          ? { type: "project", id: `prj_${n}` }
          : { type: "project", id: `prj_${n}`, tenantId: orgId },
      outcome: "success",
    }),
  },
});

const seededStore = async (): Promise<Store> => {
  const store = createInMemoryStore();
  await store.members.put({
    id: "mem_owner",
    userId: "usr_owner",
    scopeType: "org",
    scopeId: "org_acme",
    role: "owner",
  });
  const drain = createAuditDrain(async (ctx) => {
    await store.auditChain.append(ctx);
  }, createInMemoryChainState());
  await drain(eventFor(1, "org_acme"));
  await drain(eventFor(2, "org_other"));
  await drain(eventFor(3, undefined));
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

test("audit.query for one organization returns only that organization's events", async () => {
  const store = await seededStore();
  const { url, dispose } = await serve(store);
  try {
    const exit = await callAs(url, "tok-owner", "audit.query", { orgId: "org_acme" });
    expect(Exit.isSuccess(exit)).toBe(true);
    const events = Exit.isSuccess(exit) ? (exit.value as ReadonlyArray<{ target: string }>) : [];
    expect(events.length).toBe(1);
    expect(events.map((event) => event.target)).toEqual(["project:prj_1"]);
  } finally {
    await dispose();
  }
});

// Each organization's records form their own chain, so that organization's slice verifies alone.
test("each organization's records verify as their own chain", async () => {
  const collected: Array<DrainContext> = [];
  const drain = createTenantAuditDrain(async (ctx) => {
    collected.push(ctx);
  });
  await drain(eventFor(1, "org_acme"));
  await drain(eventFor(2, "org_other"));
  await drain(eventFor(3, "org_acme"));
  await drain(eventFor(4, "org_other"));

  const acme = await verifyChain(recordsOfOrg(collected, "org_acme"));
  const other = await verifyChain(recordsOfOrg(collected, "org_other"));
  expect(acme).toEqual({ ok: true, checked: 2 });
  expect(other).toEqual({ ok: true, checked: 2 });
});

// Signs the events through the tenant drain, then stores each record in the chain and, when withRow says so, its audit row.
const writeTrail = async (
  store: Store,
  events: ReadonlyArray<DrainContext>,
  withRow: (ctx: DrainContext) => boolean,
): Promise<void> => {
  const signed: Array<DrainContext> = [];
  const drain = createTenantAuditDrain(async (ctx) => {
    signed.push(ctx);
  });
  for (const event of events) await drain(event);
  for (const ctx of signed) {
    await store.auditChain.append(ctx);
    if (withRow(ctx)) {
      await store.audit.append({
        id: ctx.event.audit?.hash ?? "",
        actor: "user:usr_owner",
        action: "project.create",
        target: "project:x",
        result: "success",
        at: ctx.event.timestamp,
      });
    }
  }
};

const exportRange = { orgId: "org_acme", from: "2026-11-27T00:00:00Z", to: "2026-11-27T23:59:59Z" };

const ownerStore = async (): Promise<Store> => {
  const store = createInMemoryStore();
  await store.members.put({
    id: "mem_owner",
    userId: "usr_owner",
    scopeType: "org",
    scopeId: "org_acme",
    role: "owner",
  });
  return store;
};

test("an organization's export succeeds while another organization has a gap", async () => {
  const store = await ownerStore();
  await writeTrail(
    store,
    [eventFor(1, "org_acme"), eventFor(2, "org_acme"), eventFor(3, "org_other")],
    (ctx) => tenantOf(ctx) !== "org_other",
  );
  const { url, dispose } = await serve(store);
  try {
    const exit = await callAs(url, "tok-owner", "audit.export", exportRange);
    expect(Exit.isSuccess(exit)).toBe(true);
    const events = Exit.isSuccess(exit) ? (exit.value as ReadonlyArray<unknown>) : [];
    expect(events.length).toBe(2);
  } finally {
    await dispose();
  }
});

test("a gap in the organization's own records refuses the export and counts only its records", async () => {
  const store = await ownerStore();
  await writeTrail(
    store,
    [eventFor(1, "org_acme"), eventFor(2, "org_acme"), eventFor(3, "org_other")],
    (ctx) => tenantOf(ctx) === "org_other" || ctx.event.timestamp.endsWith("01Z"),
  );
  const { url, dispose } = await serve(store);
  try {
    const exit = await callAs(url, "tok-owner", "audit.export", exportRange);
    expect(Exit.isFailure(exit)).toBe(true);
    const cause = JSON.stringify(exit);
    expect(cause).toContain("Conflict");
    expect(cause).toContain("1 of this organization");
  } finally {
    await dispose();
  }
});
