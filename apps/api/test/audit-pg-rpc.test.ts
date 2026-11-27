import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { PanelRpc } from "@scalia/contracts";
import { Effect, Exit, Layer, ManagedRuntime } from "effect";
import { FetchHttpClient, HttpClient, HttpClientRequest, HttpServer } from "effect/http";
import { RpcClient, RpcSerialization } from "effect/rpc";
import type { DrainContext } from "evlog";
import { buildAuditFields } from "evlog";
import { createTenantAuditDrain } from "@/audit/pipeline";
import { createPostgresStore } from "@/rpc/pg-store";
import type { Principal } from "@/rpc/ports";
import type { Store } from "@/rpc/store";
import { auditSinkFor, makeServerLayer } from "@/server";

// Runs only when a test database is configured. Refuses any database whose name does not end in _test.
const url = process.env.SCALIA_DB_URL ?? "";
const hasDb = url !== "";
if (hasDb && !new URL(url).pathname.slice(1).endsWith("_test")) {
  throw new Error(
    "SCALIA_DB_URL must point at a database whose name ends in _test; refusing to run",
  );
}

// End to end on Postgres: events written by the server's sink, read back by audit.query over RPC.
describe.skipIf(!hasDb)("audit over rpc on postgres", () => {
  let sql: Bun.SQL;
  let store: Store;
  const written: Array<string> = [];
  const suffix = crypto.randomUUID().slice(0, 8);
  const otherOrg = `org_other_${suffix}`;
  let orgId = "";
  let userId = "";
  let token = "";

  const authenticator = {
    authenticate: async (candidate: string): Promise<Principal | null> =>
      candidate === token ? { userId, recentMfaAt: null } : null,
  };

  beforeAll(async () => {
    sql = new Bun.SQL(url);
    store = createPostgresStore();
    const [org] = await sql`insert into organization (id, name, slug)
      values (gen_random_uuid(), 'Audit test org', ${`org-audit-${suffix}`}) returning id`;
    orgId = org.id as string;
    const [user] = await sql`insert into "user" (id, email, name, created_at, updated_at)
      values (gen_random_uuid(), ${`${suffix}@example.test`}, 'Audit owner', now(), now()) returning id`;
    userId = user.id as string;
    token = `tok-${suffix}`;
    await store.members.put({
      id: crypto.randomUUID(),
      userId,
      scopeType: "org",
      scopeId: orgId,
      role: "owner",
    });

    // The server's own sink, fed by a per-organization drain, as installAuditDrain wires it.
    const sink = auditSinkFor(store);
    const drain = createTenantAuditDrain(
      async (ctx) => {
        const hash = ctx.event.audit?.hash;
        if (hash !== undefined) written.push(hash);
        await sink(ctx);
      },
      await store.auditChain.heads(),
    );
    await drain(eventFor(1, orgId));
    await drain(eventFor(2, otherOrg));
  });

  afterAll(async () => {
    for (const hash of written) await sql`delete from audit_event where id = ${hash}`;
    await sql`delete from audit_chain where tenant in (${orgId}, ${otherOrg})`;
    await sql`delete from member where organization_id = ${orgId}`;
    await sql`delete from organization where id = ${orgId}`;
    await sql`delete from "user" where id = ${userId}`;
    await sql.close();
  });

  const eventFor = (n: number, tenant: string): DrainContext => ({
    event: {
      timestamp: `2026-11-27T12:00:0${n}Z`,
      level: "info",
      service: "scalia-api",
      environment: "test",
      audit: buildAuditFields({
        action: "project.create",
        actor: { type: "user", id: "usr_owner" },
        target: { type: "project", id: `prj_${n}_${suffix}`, tenantId: tenant },
        outcome: "success",
      }),
    },
  });

  test("audit.query returns this organization's events from the postgres chain only", async () => {
    const runtime = ManagedRuntime.make(makeServerLayer(0, { store, authenticator }));
    const server = await runtime.runPromise(HttpServer.HttpServer);
    if (server.address._tag === "UnixPathAddress")
      throw new Error("the test server must listen on TCP");
    const callUrl = `http://127.0.0.1:${server.address.port}/rpc`;
    try {
      const protocol = RpcClient.layerProtocolHttp({
        url: callUrl,
        transformClient: (client) =>
          HttpClient.mapRequest(client, HttpClientRequest.bearerToken(token)),
      }).pipe(Layer.provide(Layer.mergeAll(RpcSerialization.layerJson, FetchHttpClient.layer)));
      const exit = await Effect.runPromise(
        Effect.scoped(
          Effect.gen(function* () {
            const client = yield* RpcClient.make(PanelRpc, { flatten: true });
            const call = client as unknown as (
              tag: string,
              input: unknown,
            ) => Effect.Effect<unknown, unknown>;
            return yield* Effect.exit(call("audit.query", { orgId }));
          }).pipe(Effect.provide(protocol)),
        ),
      );
      expect(Exit.isSuccess(exit)).toBe(true);
      const events = Exit.isSuccess(exit) ? (exit.value as ReadonlyArray<{ target: string }>) : [];
      expect(events.map((event) => event.target)).toEqual([`project:prj_1_${suffix}`]);
    } finally {
      await runtime.dispose();
    }
  });
});
