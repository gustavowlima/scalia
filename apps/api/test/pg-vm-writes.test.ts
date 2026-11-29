import { expect, test } from "bun:test";
import { Effect, Layer } from "effect";
import { VmDeliveryKey, vmDeliveryKeyPostgres } from "@/agent/delivery-key";
import type { KeyBytes } from "@/crypto/envelope";
import { makePanelDrizzle, PanelDbLive } from "@/db/client";
import type { IssuedCertificate } from "@/domains/acme";
import { installOnEdges } from "@/domains/auto";
import { routesFor } from "@/domains/edge-routes";
import { makeEdgeStore } from "@/domains/pg-edge-store";
import { assignReplicaAddress, replicaAddressPostgres } from "@/network/replica-address";

// The database writes of the registration (delivery key) and the placement (replica address), against scalia_test.
// Runs only when a test database is configured. Refuses any database whose name does not end in _test.
const url = process.env.SCALIA_DB_URL ?? "";
const hasDb = url !== "";
if (hasDb && !new URL(url).pathname.slice(1).endsWith("_test")) {
  throw new Error(
    "SCALIA_DB_URL must point at a database whose name ends in _test; refusing to run",
  );
}

const DELIVERY_KEY = `${"C".repeat(87)}=`;
const DIGEST = `sha256:${"b".repeat(64)}`;

// Runs an Effect with the panel database, in a scope that holds the client for the store's reads.
const withDb = <A>(use: (store: ReturnType<typeof makeEdgeStore>) => Effect.Effect<A>) =>
  Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        return yield* use(makeEdgeStore(yield* makePanelDrizzle));
      }),
    ).pipe(Effect.provide(PanelDbLive)),
  );

const seedOrg = async (sql: Bun.SQL, suffix: string) => {
  const [org] = await sql`insert into organization (id, name, slug)
    values (gen_random_uuid(), 'VM writes test org', ${`vmw-org-${suffix}`}) returning id`;
  return org.id as string;
};

const seedEdge = async (sql: Bun.SQL, orgId: string, suffix: string, key: string | null) => {
  const [edge] =
    await sql`insert into vm (id, org_id, name, roles, state, last_seen_at, delivery_public_key)
    values (gen_random_uuid(), ${orgId}, ${`edge-${suffix}`}, '["edge"]'::jsonb, 'ready', now(), ${key})
    returning id`;
  return edge.id as string;
};

// A service with a live release, a custom domain, and a worker VM with one replica that has no address yet.
const seedService = async (sql: Bun.SQL, orgId: string, suffix: string) => {
  const host = `vmw-${suffix}.example.com`;
  const [project] = await sql`insert into project (id, org_id, name, slug)
    values (gen_random_uuid(), ${orgId}, 'VM writes project', ${`vmw-prj-${suffix}`}) returning id`;
  const [env] = await sql`insert into environment (id, project_id, name, kind)
    values (gen_random_uuid(), ${project.id}, 'prod', 'standard') returning id`;
  const [service] = await sql`insert into service
    (id, scope_type, scope_id, env_id, name, port, health_check, resource_class, replicas, exposed)
    values (gen_random_uuid(), 'project', ${project.id}, ${env.id}, 'api', 8080,
      '{"path":"/healthz","intervalSeconds":5,"timeoutSeconds":2,"threshold":3}'::jsonb,
      'small', 1, true) returning id`;
  const [release] = await sql`insert into release (id, service_id, number, image_digest, status)
    values (gen_random_uuid(), ${service.id}, 1, ${DIGEST}, 'live') returning id`;
  await sql`insert into domain (id, service_id, host, kind, verification_token, status)
    values (gen_random_uuid(), ${service.id}, ${host}, 'custom', ${"v".repeat(64)}, 'active')`;
  const [worker] = await sql`insert into vm (id, org_id, name, roles, state)
    values (gen_random_uuid(), ${orgId}, ${`worker-${suffix}`}, '["worker"]'::jsonb, 'ready') returning id`;
  const [replica] = await sql`insert into replica (id, release_id, vm_id, status)
    values (gen_random_uuid(), ${release.id}, ${worker.id}, 'running') returning id`;
  return { host, serviceId: service.id as string, replicaId: replica.id as string };
};

const readReplicaIp = async (sql: Bun.SQL, replicaId: string) => {
  const [row] = await sql`select ip from replica where id = ${replicaId}`;
  return row.ip as string | null;
};

test.skipIf(!hasDb)(
  "the delivery key write records the key on the VM row, and the edge source reads it back",
  async () => {
    const sql = new Bun.SQL(url);
    try {
      const orgId = await seedOrg(sql, crypto.randomUUID().slice(0, 8));
      const edgeId = await seedEdge(sql, orgId, crypto.randomUUID().slice(0, 8), null);
      await Effect.runPromise(
        Effect.gen(function* () {
          const keys = yield* VmDeliveryKey;
          yield* keys.record(edgeId, DELIVERY_KEY);
        }).pipe(Effect.provide(vmDeliveryKeyPostgres.pipe(Layer.provide(PanelDbLive)))),
      );
      const seen = await withDb((store) => store.vmsOf(orgId));
      expect(seen.find((vm) => vm.id === edgeId)?.deliveryPublicKey).toBe(DELIVERY_KEY);
    } finally {
      await sql.close();
    }
  },
);

test.skipIf(!hasDb)(
  "an edge with no recorded delivery key is refused by name when a certificate is installed on it",
  async () => {
    const sql = new Bun.SQL(url);
    try {
      const orgId = await seedOrg(sql, crypto.randomUUID().slice(0, 8));
      const edgeId = await seedEdge(sql, orgId, crypto.randomUUID().slice(0, 8), null);
      const seen = await withDb((store) => store.vmsOf(orgId));
      const edge = seen.find((vm) => vm.id === edgeId);
      expect(edge?.deliveryPublicKey).toBeNull();
      // installOnEdges reads the certificate only for an edge with a key; this edge is refused before it is touched.
      const issued = {} as IssuedCertificate;
      const refusal = await Effect.runPromise(
        installOnEdges({
          issued,
          certificate: { host: "app.example.test", version: 1 },
          edges: [{ id: edgeId, deliveryPublicKey: edge?.deliveryPublicKey ?? null }],
          // The key-encryption key is read only when an edge has a key; this edge has none, so it is never used.
          dek: new Uint8Array(32) as KeyBytes,
          install: () => Effect.void,
        }).pipe(Effect.result),
      );
      expect(refusal._tag).toBe("Failure");
      if (refusal._tag !== "Failure") throw new Error("the install must be refused");
      expect(refusal.failure.cause).toContain(`edge ${edgeId} has no delivery key recorded`);
    } finally {
      await sql.close();
    }
  },
);

test.skipIf(!hasDb)(
  "a placed replica's address is written to its row and routed by the edge source",
  async () => {
    const sql = new Bun.SQL(url);
    try {
      const orgId = await seedOrg(sql, crypto.randomUUID().slice(0, 8));
      const { host, replicaId } = await seedService(sql, orgId, crypto.randomUUID().slice(0, 8));
      expect(await readReplicaIp(sql, replicaId)).toBeNull();

      const ip = await Effect.runPromise(
        assignReplicaAddress(replicaId, "10.96.0.32/27", 2).pipe(
          Effect.provide(replicaAddressPostgres.pipe(Layer.provide(PanelDbLive))),
        ),
      );
      expect(ip).toBe("10.96.0.34");
      expect(await readReplicaIp(sql, replicaId)).toBe("10.96.0.34");

      const targets = await withDb((store) => store.hostTargetsOf(orgId));
      const target = targets.find((item) => item.host === host);
      expect(target?.ips).toEqual(["10.96.0.34"]);
      const routes = routesFor(host, targets);
      expect(routes).toEqual({
        ok: true,
        value: [
          {
            host,
            upstreams: [{ ip: "10.96.0.34", port: 8080 }],
            health: { path: "/healthz", intervalSeconds: 5, timeoutSeconds: 2, threshold: 3 },
            ipRules: [],
          },
        ],
      });
    } finally {
      await sql.close();
    }
  },
);

test.skipIf(!hasDb)(
  "a placement refuses a host outside its pair subnet and an unknown replica, and writes nothing",
  async () => {
    const sql = new Bun.SQL(url);
    try {
      const orgId = await seedOrg(sql, crypto.randomUUID().slice(0, 8));
      const { replicaId } = await seedService(sql, orgId, crypto.randomUUID().slice(0, 8));

      const outside = await Effect.runPromise(
        assignReplicaAddress(replicaId, "10.96.0.32/27", 40).pipe(
          Effect.provide(replicaAddressPostgres.pipe(Layer.provide(PanelDbLive))),
          Effect.result,
        ),
      );
      expect(outside._tag).toBe("Failure");
      if (outside._tag !== "Failure") throw new Error("host 40 must be refused");
      expect(outside.failure.cause).toContain("replica host 40 is outside 2..31");
      expect(await readReplicaIp(sql, replicaId)).toBeNull();

      const unknown = await Effect.runPromise(
        assignReplicaAddress(crypto.randomUUID(), "10.96.0.32/27", 2).pipe(
          Effect.provide(replicaAddressPostgres.pipe(Layer.provide(PanelDbLive))),
          Effect.result,
        ),
      );
      expect(unknown._tag).toBe("Failure");
      if (unknown._tag !== "Failure") throw new Error("an unknown replica must be refused");
      expect(unknown.failure.cause).toContain("is recorded, so its address cannot be written");
    } finally {
      await sql.close();
    }
  },
);
