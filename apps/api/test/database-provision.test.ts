// Managed database provisioning (databases/provision.ts) against scalia_test: placement and address, the sends to a fake agent
// hub, the secrets sealed for the VM, the project secrets kept for a restore, and the status. Runs only when a test database is
// configured, and refuses any database whose name does not end in _test.
import { expect, test } from "bun:test";
import { type AgentOperation, AgentOperationEvent } from "@scalia/contracts";
import { openDelivery } from "@scalia/delivery";
import { Effect, Layer, ManagedRuntime, Schedule, Schema } from "effect";
import { databaseUrlsFor } from "@/databases/consumer-url";
import { databaseRowsPostgres } from "@/databases/database-rows";
import {
  BACKUP_CIPHER_SECRET,
  type ProvisionPorts,
  passwordSecretOf,
  runDatabaseProvisioning,
} from "@/databases/provision";
import { makePanelDrizzle, PanelDbLive } from "@/db/client";
import { firewallRowsPostgres } from "@/deploy/firewall-rows";
import { replicaRowsPostgres } from "@/deploy/replica-rows";
import { pairBridgeName } from "@/network/pair-bridge";
import type { SecretKeys } from "@/rpc/handlers";
import { createPostgresStore } from "@/rpc/pg-store";
import { secretBinding } from "@/rpc/store";
import { createSecretVersion } from "@/secrets/versions";
import { recordingAgentHub } from "./support/agent-hub-fake";

const url = process.env.SCALIA_DB_URL ?? "";
const hasDb = url !== "";
if (hasDb && !new URL(url).pathname.slice(1).endsWith("_test")) {
  throw new Error(
    "SCALIA_DB_URL must point at a database whose name ends in _test; refusing to run",
  );
}

const IMAGE = `registry.test/scalia-postgres@sha256:${"d".repeat(64)}`;
const DATA_KEY = new Uint8Array(32).fill(9) as Uint8Array<ArrayBuffer>;
const keys: SecretKeys = { dataKey: async () => ({ ok: true, key: DATA_KEY }) };

// One organization with a project, an environment on pair 0, a ready worker on block 4 with a delivery key, a validated storage
// connection whose credential is an organization secret, and a database creating there.
const seed = async (sql: Bun.SQL) => {
  const store = createPostgresStore();
  const suffix = crypto.randomUUID().slice(0, 8);
  const vmKeys = (await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, [
    "deriveBits",
  ])) as CryptoKeyPair;
  const publicKey = new Uint8Array(
    await crypto.subtle.exportKey("raw", vmKeys.publicKey),
  ).toBase64();
  const [org] = await sql`insert into organization (id, name, slug)
    values (gen_random_uuid(), 'db test org', ${`db-org-${suffix}`}) returning id, slug`;
  const [project] = await sql`insert into project (id, org_id, name, slug)
    values (gen_random_uuid(), ${org.id}, 'db project', ${`db-prj-${suffix}`}) returning id, slug`;
  const [env] = await sql`insert into environment (id, project_id, name, kind, subnet_alloc)
    values (gen_random_uuid(), ${project.id}, 'prod', 'standard', 0) returning id`;
  const [worker] =
    await sql`insert into vm (id, org_id, name, roles, state, capabilities, replica_block, delivery_public_key)
    values (gen_random_uuid(), ${org.id}, ${`worker-${suffix}`}, '["worker"]'::jsonb, 'ready',
      '{"kvm":false,"vtpm":false,"cpus":4,"memoryMb":8192,"diskMb":10240}'::jsonb, '4', ${publicKey}) returning id`;
  const orgScope = { scopeType: "org" as const, scopeId: org.id as string };
  const credential = JSON.stringify({
    accessKeyId: "AKIATEST",
    secretAccessKey: "s3-secret-value",
  });
  await store.secrets.put({
    ...orgScope,
    name: "BACKUP_S3",
    deleted: false,
    versions: [
      await createSecretVersion(
        [],
        DATA_KEY,
        new TextEncoder().encode(credential),
        secretBinding(orgScope, "BACKUP_S3"),
      ),
    ],
  });
  const storageId = crypto.randomUUID();
  const connection = {
    endpoint: "https://s3.example.com:9000",
    bucket: "acme-backups",
    region: "us-east-1",
    prefix: "scalia/",
    objectLock: true,
    credentialSecretName: "BACKUP_S3",
  };
  await store.storage.put({
    id: storageId,
    orgId: org.id,
    name: "backups",
    declared: { ...connection, organizationRequiresObjectLock: false },
    connection: { ...connection, status: "validated" },
  });
  const databaseId = crypto.randomUUID();
  await store.databases.put({
    id: databaseId,
    envId: env.id,
    version: "18",
    sizeClass: "small",
    storageId,
    status: "creating",
  });
  return {
    store,
    databaseId,
    envId: env.id as string,
    vmId: worker.id as string,
    projectId: project.id as string,
    orgSlug: org.slug as string,
    projectSlug: project.slug as string,
    vmPrivateKey: vmKeys.privateKey,
  };
};

// One round of the provisioning loop over the real Postgres rows and a fake hub that answers with `answer`.
const provisionOnce = async (
  ports: ProvisionPorts,
  answer: Parameters<typeof recordingAgentHub>[0],
) => {
  const hub = recordingAgentHub(answer);
  const runtime = ManagedRuntime.make(
    Layer.mergeAll(
      hub.layer,
      replicaRowsPostgres.pipe(Layer.provide(PanelDbLive)),
      firewallRowsPostgres.pipe(Layer.provide(PanelDbLive)),
      databaseRowsPostgres.pipe(Layer.provide(PanelDbLive)),
    ),
  );
  await runtime.runPromise(runDatabaseProvisioning(ports, Schedule.recurs(0)));
  return hub.published.flatMap(
    (event): Array<AgentOperation> =>
      Schema.is(AgentOperationEvent)(event) ? [event.operation] : [],
  );
};

const portsFor = (seeded: Awaited<ReturnType<typeof seed>>, sql: Bun.SQL): ProvisionPorts => ({
  store: seeded.store,
  keys,
  image: IMAGE,
  deliveryKeyOf: (vmId) =>
    Effect.promise(async () => {
      const [row] = await sql`select delivery_public_key from vm where id = ${vmId}`;
      return (row?.delivery_public_key as string | undefined) ?? null;
    }),
});

test.skipIf(!hasDb)(
  "a creating database is placed on the pair, gets its sealed secrets and image, and is ready once db.create answers",
  async () => {
    const sql = new Bun.SQL(url);
    try {
      const seeded = await seed(sql);
      const operations = await provisionOnce(portsFor(seeded, sql), () => ({ ok: true }));
      const unit = `scalia-db-${seeded.databaseId}`;
      expect(operations.map((op) => op.op)).toEqual([
        "bridge.apply",
        "nftables.apply",
        "secrets.deliver",
        "image.pull",
        "db.create",
      ]);
      expect(operations[0]).toEqual({
        op: "bridge.apply",
        name: pairBridgeName(seeded.envId),
        address: "10.96.16.1/27",
        mtu: 1420,
      });
      // The database's address is in its pair's set, so its traffic passes the pair rules.
      const ruleset = operations[1];
      if (ruleset?.op !== "nftables.apply") throw new Error("expected the ruleset second");
      expect(ruleset.ruleset).toContain("10.96.16.2");
      expect(operations[4]).toEqual({
        op: "db.create",
        instance: seeded.databaseId,
        image: IMAGE,
        network: pairBridgeName(seeded.envId),
        ip: "10.96.16.2",
        memoryMb: expect.any(Number),
        pidsLimit: 512,
        repo: {
          endpoint: "s3.example.com",
          port: 9000,
          uriStyle: "path",
          bucket: "acme-backups",
          region: "us-east-1",
          path: `/scalia/${seeded.orgSlug}/${seeded.projectSlug}/prod/${seeded.databaseId}`,
        },
      });

      // The VM opens the four values with its own key: the S3 credential of the connection, and the two generated secrets.
      const deliver = operations[2];
      if (deliver?.op !== "secrets.deliver") throw new Error("expected secrets.deliver third");
      expect(deliver.unit).toBe(unit);
      const opened = Object.fromEntries(
        (await openDelivery(seeded.vmPrivateKey, deliver.bundle)).map((item) => [
          item.name,
          item.value,
        ]),
      );
      expect(opened.PGBACKREST_REPO1_S3_KEY).toBe("AKIATEST");
      expect(opened.PGBACKREST_REPO1_S3_KEY_SECRET).toBe("s3-secret-value");
      expect(opened.POSTGRES_PASSWORD?.length).toBeGreaterThanOrEqual(32);
      expect(opened.PGBACKREST_REPO1_CIPHER_PASS?.length).toBeGreaterThanOrEqual(32);

      // Both generated values are kept as project secrets: a restore needs the same passphrase.
      const projectScope = { scopeType: "project" as const, scopeId: seeded.projectId };
      expect(await seeded.store.secrets.get(projectScope, BACKUP_CIPHER_SECRET)).toBeDefined();
      expect(
        await seeded.store.secrets.get(projectScope, passwordSecretOf(seeded.databaseId)),
      ).toBeDefined();

      const [row] =
        await sql`select status, ip, vm_id from managed_database where id = ${seeded.databaseId}`;
      expect(row).toEqual({ status: "ready", ip: "10.96.16.2", vm_id: seeded.vmId });
    } finally {
      await sql.close();
    }
  },
);

test.skipIf(!hasDb)(
  "a db.create the VM refuses fails the database, and its address stays reserved from replicas",
  async () => {
    const sql = new Bun.SQL(url);
    try {
      const seeded = await seed(sql);
      await provisionOnce(portsFor(seeded, sql), (event) =>
        event.kind === "operation" && event.operation.op === "db.create"
          ? { ok: false, cause: "pgBackRest stanza-create failed: HTTP 403" }
          : { ok: true },
      );
      const [row] =
        await sql`select status, ip from managed_database where id = ${seeded.databaseId}`;
      expect(row).toEqual({ status: "failed", ip: "10.96.16.2" });
    } finally {
      await sql.close();
    }
  },
);

test.skipIf(!hasDb)("a database with no storage connection is failed with the fix", async () => {
  const sql = new Bun.SQL(url);
  try {
    const seeded = await seed(sql);
    await sql`update managed_database set storage_connection_id = null where id = ${seeded.databaseId}`;
    const operations = await provisionOnce(portsFor(seeded, sql), () => ({ ok: true }));
    expect(operations).toEqual([]);
    const [row] = await sql`select status from managed_database where id = ${seeded.databaseId}`;
    expect(row?.status).toBe("failed");
  } finally {
    await sql.close();
  }
});

test.skipIf(!hasDb)("a service that consumes a ready database gets its DATABASE_URL", async () => {
  const sql = new Bun.SQL(url);
  try {
    const seeded = await seed(sql);
    await provisionOnce(portsFor(seeded, sql), () => ({ ok: true }));
    const [service] = await sql`insert into service
      (id, scope_type, scope_id, env_id, name, port, health_check, resource_class, replicas, exposed)
      values (gen_random_uuid(), 'project', ${seeded.projectId}, ${seeded.envId}, 'api', 8080,
        '{"path":"/healthz","intervalSeconds":5,"timeoutSeconds":2,"threshold":3}'::jsonb, 'small', 1, false) returning id`;
    await sql`insert into database_consumer (database_id, service_id) values (${seeded.databaseId}, ${service.id})`;
    const runtime = ManagedRuntime.make(PanelDbLive);
    const urls = await runtime.runPromise(
      makePanelDrizzle.pipe(
        Effect.flatMap((db) => databaseUrlsFor(db, seeded.store, keys)(service.id as string)),
      ),
    );
    expect(urls).toHaveLength(1);
    expect(urls[0]?.name).toBe("DATABASE_URL");
    expect(urls[0]?.value).toMatch(/^postgresql:\/\/postgres:[^@]+@10\.96\.16\.2:5432\/postgres$/);
  } finally {
    await sql.close();
  }
});

test.skipIf(!hasDb)(
  "a preview database with no storage runs without backups: password only, no repo",
  async () => {
    const sql = new Bun.SQL(url);
    try {
      const seeded = await seed(sql);
      await sql`update environment set kind = 'preview' where id = ${seeded.envId}`;
      await sql`update managed_database set storage_connection_id = null where id = ${seeded.databaseId}`;
      const operations = await provisionOnce(portsFor(seeded, sql), () => ({ ok: true }));
      const create = operations.find((op) => op.op === "db.create");
      if (create?.op !== "db.create") throw new Error("expected db.create");
      expect(create.repo).toBeUndefined();
      const deliver = operations.find((op) => op.op === "secrets.deliver");
      if (deliver?.op !== "secrets.deliver") throw new Error("expected secrets.deliver");
      expect(
        (await openDelivery(seeded.vmPrivateKey, deliver.bundle)).map((item) => item.name),
      ).toEqual(["POSTGRES_PASSWORD"]);
      const [row] = await sql`select status from managed_database where id = ${seeded.databaseId}`;
      expect(row?.status).toBe("ready");
    } finally {
      await sql.close();
    }
  },
);
