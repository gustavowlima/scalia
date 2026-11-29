// spec database-delete against scalia_test: a "deleting" database is removed from its VM (db.delete), then its row goes with its
// consumer links and restore jobs, and the VM's firewall is applied again. Runs only when a test database is configured, and
// refuses any database whose name does not end in _test.
import { expect, test } from "bun:test";
import { type AgentOperation, AgentOperationEvent } from "@scalia/contracts";
import { Layer, ManagedRuntime, Schedule, Schema } from "effect";
import { databaseRowsPostgres } from "@/databases/database-rows";
import { runDatabaseRemoval } from "@/databases/remove";
import { PanelDbLive } from "@/db/client";
import { firewallRowsPostgres } from "@/deploy/firewall-rows";
import { recordingAgentHub } from "./support/agent-hub-fake";

const url = process.env.SCALIA_DB_URL ?? "";
const hasDb = url !== "";
if (hasDb && !new URL(url).pathname.slice(1).endsWith("_test")) {
  throw new Error(
    "SCALIA_DB_URL must point at a database whose name ends in _test; refusing to run",
  );
}

// One organization with an environment, a worker, a consumer service and a database marked deleting (placed on the worker
// unless `placed` is false), with one consumer link and one restore job.
const seed = async (sql: Bun.SQL, placed = true) => {
  const suffix = crypto.randomUUID().slice(0, 8);
  const [org] = await sql`insert into organization (id, name, slug)
    values (gen_random_uuid(), 'rm org', ${`rm-org-${suffix}`}) returning id`;
  const [project] = await sql`insert into project (id, org_id, name, slug)
    values (gen_random_uuid(), ${org.id}, 'rm project', ${`rm-prj-${suffix}`}) returning id`;
  const [env] = await sql`insert into environment (id, project_id, name, kind, subnet_alloc)
    values (gen_random_uuid(), ${project.id}, 'prod', 'standard', 0) returning id`;
  const [worker] = await sql`insert into vm (id, org_id, name, roles, state, replica_block)
    values (gen_random_uuid(), ${org.id}, ${`worker-${suffix}`}, '["worker"]'::jsonb, 'ready', '4') returning id`;
  const [service] = await sql`insert into service (id, scope_type, scope_id, env_id, name, replicas)
    values (gen_random_uuid(), 'project', ${project.id}, ${env.id}, 'api', 1) returning id`;
  const databaseId = crypto.randomUUID();
  await sql`insert into managed_database (id, env_id, version, size_class, status, vm_id, ip)
    values (${databaseId}, ${env.id}, '18', 'small', 'deleting',
      ${placed ? worker.id : null}, ${placed ? "10.96.16.2" : null})`;
  await sql`insert into database_consumer (database_id, service_id) values (${databaseId}, ${service.id})`;
  await sql`insert into restore_job (id, database_id, point_in_time, status)
    values (gen_random_uuid(), ${databaseId}, now(), 'discarded')`;
  return { databaseId, vmId: worker.id as string };
};

const removeOnce = async (answer: Parameters<typeof recordingAgentHub>[0]) => {
  const hub = recordingAgentHub(answer);
  const runtime = ManagedRuntime.make(
    Layer.mergeAll(
      hub.layer,
      firewallRowsPostgres.pipe(Layer.provide(PanelDbLive)),
      databaseRowsPostgres.pipe(Layer.provide(PanelDbLive)),
    ),
  );
  await runtime.runPromise(runDatabaseRemoval(Schedule.recurs(0)));
  await runtime.dispose();
  return hub.published.flatMap(
    (event): Array<AgentOperation & { readonly target?: string }> =>
      Schema.is(AgentOperationEvent)(event) ? [event.operation] : [],
  );
};

const rowsOf = async (sql: Bun.SQL, databaseId: string) => ({
  database: (await sql`select status from managed_database where id = ${databaseId}`)[0] as
    | { status: string }
    | undefined,
  consumers: (await sql`select 1 from database_consumer where database_id = ${databaseId}`).length,
  restores: (await sql`select 1 from restore_job where database_id = ${databaseId}`).length,
});

test.skipIf(!hasDb)(
  "a deleting database is removed from its VM, then its row, links and restore jobs go and the firewall is applied again",
  async () => {
    const sql = new Bun.SQL(url);
    try {
      const seeded = await seed(sql);
      const operations = await removeOnce(() => ({ ok: true }));
      const mine = operations.filter(
        (op) => op.op !== "db.delete" || op.instance === seeded.databaseId,
      );
      expect(mine.find((op) => op.op === "db.delete")).toEqual({
        op: "db.delete",
        instance: seeded.databaseId,
        confirm: "delete-database",
      });
      const ruleset = mine.find((op) => op.op === "nftables.apply");
      expect(ruleset?.op === "nftables.apply" ? ruleset.ruleset : "").not.toContain("10.96.16.2");
      expect(await rowsOf(sql, seeded.databaseId)).toEqual({
        database: undefined,
        consumers: 0,
        restores: 0,
      });
    } finally {
      await sql.close();
    }
  },
);

test.skipIf(!hasDb)(
  "a db.delete the VM refuses leaves the database deleting, with its links, for the next round",
  async () => {
    const sql = new Bun.SQL(url);
    try {
      const seeded = await seed(sql);
      // The fake answers each published event; only this database's db.delete is refused.
      await removeOnce((event) =>
        Schema.is(AgentOperationEvent)(event) &&
        event.operation.op === "db.delete" &&
        event.operation.instance === seeded.databaseId
          ? { ok: false, cause: "systemctl stop failed" }
          : { ok: true },
      );
      expect(await rowsOf(sql, seeded.databaseId)).toEqual({
        database: { status: "deleting" },
        consumers: 1,
        restores: 1,
      });
    } finally {
      await sql.close();
    }
  },
);

test.skipIf(!hasDb)("a database never placed on a VM is removed with no send", async () => {
  const sql = new Bun.SQL(url);
  try {
    const seeded = await seed(sql, false);
    const operations = await removeOnce(() => ({ ok: true }));
    expect(
      operations.some((op) => op.op === "db.delete" && op.instance === seeded.databaseId),
    ).toBe(false);
    expect((await rowsOf(sql, seeded.databaseId)).database).toBeUndefined();
  } finally {
    await sql.close();
  }
});
