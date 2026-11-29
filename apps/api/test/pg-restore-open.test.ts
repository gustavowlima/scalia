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

// After a restart, only restores that are not switched or discarded are resumed (T068).
describe.skipIf(!hasDb)("postgres: open restores", () => {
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
      values (gen_random_uuid(), 'Open restore org', ${`org-or-${suffix}`}) returning id`;
    orgId = org.id as string;
    const [project] = await sql`insert into project (id, org_id, name, slug)
      values (gen_random_uuid(), ${orgId}, 'Open restore project', ${`prj-or-${suffix}`}) returning id`;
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

  test("open returns the running restores and leaves out the finished ones", async () => {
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
    const running = crypto.randomUUID();
    const finished = crypto.randomUUID();
    const pointInTime = new Date("2026-11-27T10:00:00Z");
    await store.restores.put({
      id: running,
      databaseId,
      job: {
        id: running,
        instanceId: running,
        pointInTime,
        phase: "restoring",
        completed: ["pending"],
      },
    });
    await store.restores.put({
      id: finished,
      databaseId,
      job: {
        id: finished,
        instanceId: finished,
        pointInTime,
        phase: "discarded",
        completed: ["pending", "restoring", "validating", "discarded"],
      },
    });
    const ids = (await store.restores.open()).map((record) => record.id);
    expect(ids).toContain(running);
    expect(ids).not.toContain(finished);
  });
});
