import { describe, expect, test } from "bun:test";
import { createPostgresStore } from "@/rpc/pg-store";
import type { Store } from "@/rpc/store";

// 002-web fields on the Postgres store (FR-024, FR-026, FR-027, FR-043, D-4). Runs only against a *_test database.
const url = process.env.SCALIA_DB_URL ?? "";
const hasDb = url !== "";
if (hasDb && !new URL(url).pathname.slice(1).endsWith("_test")) {
  throw new Error(
    "SCALIA_DB_URL must point at a database whose name ends in _test; refusing to run",
  );
}

describe.skipIf(!hasDb)("postgres store, 002-web fields", () => {
  const sql = new Bun.SQL(url);
  const store: Store = createPostgresStore();

  const seed = async () => {
    const suffix = crypto.randomUUID().slice(0, 8);
    const [org] = await sql`insert into organization (id, name, slug)
      values (gen_random_uuid(), 'Web org', ${`org-${suffix}`}) returning id`;
    const [project] = await sql`insert into project (id, org_id, name, slug)
      values (gen_random_uuid(), ${org.id}, 'Web project', ${`prj-${suffix}`}) returning id`;
    const [env] = await sql`insert into environment (id, project_id, name, kind)
      values (gen_random_uuid(), ${project.id}, 'prod', 'standard') returning id`;
    const [service] = await sql`insert into service
      (id, scope_type, scope_id, env_id, name, port, health_check, resource_class, replicas, exposed)
      values (gen_random_uuid(), 'project', ${project.id}, ${env.id}, 'web', 8080, '{}'::jsonb, 'small', 1, false)
      returning id`;
    const [user] = await sql`insert into "user" (id, email, name, created_at, updated_at)
      values (gen_random_uuid(), ${`${suffix}@example.test`}, 'Ana Owner', now(), now()) returning id`;
    return {
      orgId: org.id as string,
      envId: env.id as string,
      serviceId: service.id as string,
      userId: user.id as string,
    };
  };

  test("database consumers are stored and read back, and an empty list clears them @002-web @FR-027", async () => {
    const { envId, serviceId } = await seed();
    const id = crypto.randomUUID();
    const base = {
      id,
      envId,
      version: "16",
      sizeClass: "small",
      storageId: null,
      status: "ready",
    };
    await store.databases.put({ ...base, consumers: [serviceId] });
    expect((await store.databases.get(id))?.consumers).toEqual([serviceId]);
    expect((await store.databases.list(envId)).find((d) => d.id === id)?.consumers).toEqual([
      serviceId,
    ]);
    await store.databases.put({ ...base, consumers: [] });
    expect((await store.databases.get(id))?.consumers).toEqual([]);
  });

  test("a storage connection keeps its last test time @002-web @FR-026", async () => {
    const { orgId } = await seed();
    const id = crypto.randomUUID();
    const declared = {
      endpoint: "https://s3.example.test",
      bucket: "scalia-backups",
      region: "us-east-1",
      prefix: "acme/shop/prod/db",
      objectLock: true,
      credentialSecretName: "",
      organizationRequiresObjectLock: false,
    };
    await store.storage.put({
      id,
      orgId,
      name: "backups",
      declared,
      connection: { ...declared, status: "validated" },
      lastTested: "2027-01-01T00:00:00.000Z",
    });
    const read = await store.storage.get(id);
    expect(read?.lastTested).toBe("2027-01-01T00:00:00.000Z");
    expect(read?.connection.objectLock).toBe(true);
  });

  test("an API token keeps the person who created it @002-web @FR-043", async () => {
    const { orgId, userId } = await seed();
    const id = crypto.randomUUID();
    await store.apiTokens.insert({
      id,
      name: "ci",
      scope: { scopeType: "org", scopeId: orgId },
      role: "viewer",
      tokenHash: crypto.randomUUID().replaceAll("-", ""),
      expiresAt: new Date(Date.now() + 86_400_000).toISOString(),
      ownerUserId: userId,
    });
    const listed = (await store.apiTokens.list()).find((t) => t.id === id);
    expect(listed?.ownerUserId).toBe(userId);
  });

  test("a secret can be scoped to a service and read back in that scope @002-web @FR-045", async () => {
    const { serviceId } = await seed();
    const scope = { scopeType: "service" as const, scopeId: serviceId };
    await store.secrets.put({
      scopeType: "service",
      scopeId: serviceId,
      name: "DATABASE_PASSWORD",
      deleted: false,
      versions: [],
    });
    const listed = await store.secrets.list(scope);
    expect(listed.map((s) => s.name)).toEqual(["DATABASE_PASSWORD"]);
    expect(listed[0]?.scopeType).toBe("service");
  });

  test("a domain reports its certificate expiry once one is issued @002-web @FR-024", async () => {
    const { serviceId } = await seed();
    const host = `shop-${crypto.randomUUID().slice(0, 8)}.example.test`;
    await store.domains.insert({
      id: crypto.randomUUID(),
      serviceId,
      host,
      kind: "custom",
      status: "active",
      verificationToken: "tok",
      expectedTxt: "x",
    });
    expect((await store.domains.byHost(host))?.certExpiresAt ?? null).toBeNull();
    await sql`update domain set cert_expires_at = '2027-03-01T00:00:00Z' where host = ${host}`;
    expect((await store.domains.byHost(host))?.certExpiresAt).toBe("2027-03-01T00:00:00.000Z");
  });

  test("the person lookup by id returns the Better Auth name @002-web @FR-029", async () => {
    const { userId } = await seed();
    expect((await store.people.byId(userId))?.name).toBe("Ana Owner");
  });
});
