import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { createPostgresStore } from "@/rpc/pg-store";
import type { Store } from "@/rpc/store";

// spec 003 (FR-001, FR-002, FR-004, FR-005, FR-011): the platform values round-trip through the Postgres store, a put
// without them does not clear them, and a row without them reads back as absent (never a default).
// Runs only when a test database is configured. Refuses any database whose name does not end in _test.
const url = process.env.SCALIA_DB_URL ?? "";
const hasDb = url !== "";
if (hasDb && !new URL(url).pathname.slice(1).endsWith("_test")) {
  throw new Error(
    "SCALIA_DB_URL must point at a database whose name ends in _test; refusing to run",
  );
}

describe.skipIf(!hasDb)("postgres store: platform values", () => {
  let sql: Bun.SQL;
  let store: Store;

  beforeAll(() => {
    sql = new Bun.SQL(url);
    store = createPostgresStore();
  });

  afterAll(async () => {
    await sql.close();
  });

  // Fresh ids per test: each seed inserts its own organization, project, environment and service.
  const seed = async () => {
    const suffix = crypto.randomUUID().slice(0, 8);
    const [org] = await sql`insert into organization (id, name, slug)
      values (gen_random_uuid(), 'Test org', ${`org-${suffix}`}) returning id`;
    const [project] = await sql`insert into project (id, org_id, name, slug)
      values (gen_random_uuid(), ${org.id}, 'Test project', ${`prj-${suffix}`}) returning id`;
    const [env] = await sql`insert into environment (id, project_id, name, kind)
      values (gen_random_uuid(), ${project.id}, 'prod', 'standard') returning id`;
    const [service] = await sql`insert into service
      (id, scope_type, scope_id, env_id, name, port, health_check, resource_class, replicas, exposed)
      values (gen_random_uuid(), 'project', ${project.id}, ${env.id}, ${`web-${suffix}`}, 8080, '{}'::jsonb, 'small', 1, false)
      returning id`;
    return {
      envId: env.id as string,
      projectId: project.id as string,
      serviceId: service.id as string,
    };
  };

  test("a service's command, run user and pids limit round-trip through the store", async () => {
    const { envId, projectId, serviceId } = await seed();
    const current = await store.services.get(serviceId);
    expect(current).toBeDefined();
    if (current === undefined) return;
    await store.services.put({
      ...current,
      envId,
      scope: { scopeType: "project", scopeId: projectId },
      command: ["node", "server.js"],
      runUser: 10001,
      pidsLimit: 256,
    });
    const back = await store.services.get(serviceId);
    expect(back?.command).toEqual(["node", "server.js"]);
    expect(back?.runUser).toBe(10001);
    expect(back?.pidsLimit).toBe(256);
  });

  test("a put that carries no platform values keeps the values already recorded", async () => {
    const { envId, projectId, serviceId } = await seed();
    const current = await store.services.get(serviceId);
    if (current === undefined) throw new Error("seeded service is missing");
    await store.services.put({
      ...current,
      envId,
      scope: { scopeType: "project", scopeId: projectId },
      runUser: 10002,
    });
    // A later write from a record that does not carry the command must not clear it.
    await store.services.put({
      ...current,
      envId,
      scope: { scopeType: "project", scopeId: projectId },
    });
    const back = await store.services.get(serviceId);
    expect(back?.runUser).toBe(10002);
  });

  test("a service with no recorded values reads back without them: no default is stored", async () => {
    const { serviceId } = await seed();
    const back = await store.services.get(serviceId);
    expect(back).toBeDefined();
    expect(back?.command).toBeUndefined();
    expect(back?.runUser).toBeUndefined();
    expect(back?.pidsLimit).toBeUndefined();
  });

  test("a release's repository round-trips, and a release without one reads back without it", async () => {
    const { serviceId } = await seed();
    const withRepo = {
      id: crypto.randomUUID(),
      serviceId,
      number: 1,
      imageDigest: `sha256:${"c".repeat(64)}`,
      status: "pending" as const,
      imageRepository: "registry.example/app",
    };
    // Built without the key: under exactOptionalPropertyTypes an absent field is not the same as an undefined one.
    const withoutRepo = {
      id: crypto.randomUUID(),
      serviceId,
      number: 2,
      imageDigest: withRepo.imageDigest,
      status: "pending" as const,
    };
    await store.releases.put(withRepo);
    await store.releases.put(withoutRepo);
    const releases = await store.releases.list(serviceId);
    expect(releases.find((r) => r.number === 1)?.imageRepository).toBe("registry.example/app");
    expect(releases.find((r) => r.number === 2)?.imageRepository).toBeUndefined();
  });
});
