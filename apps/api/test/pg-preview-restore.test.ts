import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { createPostgresStore } from "@/rpc/pg-store";
import type { Store } from "@/rpc/store";

// Runs only when a test database is configured. Refuses any database whose name does not end in _test.
const url = process.env.SCALIA_DB_URL ?? "";
const hasDb = url !== "";
if (hasDb && !new URL(url).pathname.slice(1).endsWith("_test")) {
  throw new Error(
    "SCALIA_DB_URL must point at a database whose name ends in _test; refusing to run",
  );
}

// A preview database has no storage connection (T066), and a restore job keeps its instance and completed phases (T068).
describe.skipIf(!hasDb)("postgres: preview databases and restore jobs", () => {
  let sql: Bun.SQL;
  let store: Store;
  let envId = "";
  let projectId = "";
  let orgId = "";
  const databaseIds: Array<string> = [];

  beforeAll(async () => {
    sql = new Bun.SQL(url);
    store = createPostgresStore();
    const suffix = crypto.randomUUID().slice(0, 8);
    const [org] = await sql`insert into organization (id, name, slug)
      values (gen_random_uuid(), 'Preview org', ${`org-pv-${suffix}`}) returning id`;
    orgId = org.id as string;
    const [project] = await sql`insert into project (id, org_id, name, slug)
      values (gen_random_uuid(), ${orgId}, 'Preview project', ${`prj-pv-${suffix}`}) returning id`;
    projectId = project.id as string;
    const [env] = await sql`insert into environment (id, project_id, name, kind)
      values (gen_random_uuid(), ${projectId}, 'preview', 'preview') returning id`;
    envId = env.id as string;
  });

  afterAll(async () => {
    for (const id of databaseIds) {
      await sql`delete from restore_job where database_id = ${id}`;
      await sql`delete from managed_database where id = ${id}`;
    }
    await sql`delete from environment where id = ${envId}`;
    await sql`delete from project where id = ${projectId}`;
    await sql`delete from organization where id = ${orgId}`;
    await sql.close();
  });

  test("a preview database without storage is stored and read back with no storage", async () => {
    const id = crypto.randomUUID();
    databaseIds.push(id);
    await store.databases.put({
      id,
      envId,
      version: "18",
      sizeClass: "small",
      storageId: null,
      status: "ready",
    });
    const read = await store.databases.get(id);
    expect(read?.storageId).toBeNull();
    expect(read?.envId).toBe(envId);
  });

  test("a restore job keeps its instance and its completed phases across reads", async () => {
    const databaseId = crypto.randomUUID();
    databaseIds.push(databaseId);
    await store.databases.put({
      id: databaseId,
      envId,
      version: "18",
      sizeClass: "small",
      storageId: null,
      status: "ready",
    });
    const restoreId = crypto.randomUUID();
    const instanceId = crypto.randomUUID();
    const pointInTime = new Date("2026-11-27T10:00:00Z");
    await store.restores.put({
      id: restoreId,
      databaseId,
      job: {
        id: restoreId,
        instanceId,
        pointInTime,
        phase: "restoring",
        completed: ["pending"],
      },
    });
    // The job moves on: the completed list grows and is kept, so a resumed job does not repeat "pending".
    await store.restores.put({
      id: restoreId,
      databaseId,
      job: {
        id: restoreId,
        instanceId,
        pointInTime,
        phase: "validating",
        completed: ["pending", "restoring", "validating"],
      },
    });
    const read = await store.restores.get(restoreId);
    expect(read?.job.instanceId).toBe(instanceId);
    expect(read?.job.phase).toBe("validating");
    expect(read?.job.completed).toEqual(["pending", "restoring", "validating"]);
    expect(read?.job.pointInTime.toISOString()).toBe(pointInTime.toISOString());
  });
});
