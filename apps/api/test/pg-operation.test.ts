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

// A deploy operation keeps the steps it completed, so a resumed deploy does not repeat them (T044, ADR-018).
describe.skipIf(!hasDb)("postgres: deploy operations keep their completed steps", () => {
  let sql: Bun.SQL;
  let store: Store;
  const operationIds: Array<string> = [];

  beforeAll(() => {
    sql = new Bun.SQL(url);
    store = createPostgresStore();
  });

  afterAll(async () => {
    for (const id of operationIds) await sql`delete from operation where id = ${id}`;
    await sql.close();
  });

  test("each phase keeps the time it first began, and a resumed step does not move it @002-web @phase-times", async () => {
    const id = crypto.randomUUID();
    operationIds.push(id);
    const base = { id, kind: "deploy", targetId: crypto.randomUUID() } as const;
    await store.operations.put({ ...base, phase: "scaling_new", completedSteps: [] });
    const first = (await store.operations.get(id))?.phaseTimes?.scaling_new;
    await new Promise((resolve) => setTimeout(resolve, 20));
    await store.operations.put({ ...base, phase: "scaling_new", completedSteps: [] });
    await store.operations.put({ ...base, phase: "health_wait", completedSteps: ["scaleNew"] });
    const times = (await store.operations.get(id))?.phaseTimes ?? {};
    expect(first).toBeDefined();
    expect(times.scaling_new).toBe(first);
    expect(Date.parse(times.health_wait ?? "")).toBeGreaterThan(Date.parse(first ?? ""));
  });

  test("the completed steps come back in order after a restart", async () => {
    const id = crypto.randomUUID();
    operationIds.push(id);
    await store.operations.put({
      id,
      kind: "deploy",
      targetId: crypto.randomUUID(),
      phase: "health_wait",
      completedSteps: ["scaleNew"],
    });
    await store.operations.put({
      id,
      kind: "deploy",
      targetId: crypto.randomUUID(),
      phase: "shifting_traffic",
      completedSteps: ["scaleNew", "awaitHealth"],
    });
    const read = await store.operations.get(id);
    expect(read?.phase).toBe("shifting_traffic");
    expect(read?.completedSteps).toEqual(["scaleNew", "awaitHealth"]);
  });
});
