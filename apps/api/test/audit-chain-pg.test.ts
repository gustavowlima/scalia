import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import type { DrainContext } from "evlog";
import { buildAuditFields } from "evlog";
import { createTenantAuditDrain } from "@/audit/pipeline";
import { recordsOfOrg, verifyChain } from "@/audit/query";
import { tenantOf } from "@/audit/tenant";
import { createPostgresStore } from "@/rpc/pg-store";
import type { Store } from "@/rpc/store";
import { auditSinkFor } from "@/server";

// Runs only when a test database is configured. Refuses any database whose name does not end in _test.
const url = process.env.SCALIA_DB_URL ?? "";
const hasDb = url !== "";
if (hasDb && !new URL(url).pathname.slice(1).endsWith("_test")) {
  throw new Error(
    "SCALIA_DB_URL must point at a database whose name ends in _test; refusing to run",
  );
}

describe.skipIf(!hasDb)("audit chain in postgres", () => {
  let sql: Bun.SQL;
  let store: Store;
  // Each run uses fresh organizations, so runs do not share chains.
  const suffix = crypto.randomUUID().slice(0, 8);
  const orgA = `org_pg_${suffix}_a`;
  const orgB = `org_pg_${suffix}_b`;
  const orgC = `org_pg_${suffix}_c`;
  const written: Array<string> = [];

  beforeAll(() => {
    sql = new Bun.SQL(url);
    store = createPostgresStore();
  });

  afterAll(async () => {
    // Test database only: remove the rows this run wrote.
    for (const hash of written) await sql`delete from audit_event where id = ${hash}`;
    await sql`delete from audit_chain where tenant in (${orgA}, ${orgB}, ${orgC})`;
    await sql.close();
  });

  const eventFor = (n: number, orgId: string): DrainContext => ({
    event: {
      timestamp: `2026-11-27T12:00:0${n}Z`,
      level: "info",
      service: "scalia-api",
      environment: "test",
      audit: buildAuditFields({
        action: "project.create",
        actor: { type: "user", id: "usr_owner" },
        target: { type: "project", id: `prj_${n}`, tenantId: orgId },
        outcome: "success",
      }),
    },
  });

  // Writes through the same sink and drain the server installs, starting from the stored heads.
  const writeThrough = async (events: ReadonlyArray<DrainContext>): Promise<void> => {
    const sink = auditSinkFor(store);
    // The hashes are taken from the signed records the sink receives, so the cleanup removes exactly what was written.
    const drain = createTenantAuditDrain(
      async (ctx) => {
        const hash = ctx.event.audit?.hash;
        if (hash !== undefined) written.push(hash);
        await sink(ctx);
      },
      await store.auditChain.heads(),
    );
    for (const event of events) await drain(event);
  };

  const chainOf = async (orgId: string): Promise<ReadonlyArray<DrainContext>> =>
    recordsOfOrg(await store.auditChain.list(), orgId);

  test("records are read back in chain order and verify", async () => {
    await writeThrough([eventFor(1, orgA), eventFor(2, orgA)]);
    const chain = await chainOf(orgA);
    expect(chain.length).toBe(2);
    expect(chain.every((record) => tenantOf(record) === orgA)).toBe(true);
    expect(await verifyChain(chain)).toEqual({ ok: true, checked: 2 });
  });

  test("a restarted drain continues the chain from the stored head", async () => {
    // First process writes two records; a second process starts later and reads the stored heads.
    await writeThrough([eventFor(3, orgB), eventFor(4, orgB)]);
    await writeThrough([eventFor(5, orgB)]);
    const chain = await chainOf(orgB);
    expect(chain.length).toBe(3);
    expect(await verifyChain(chain)).toEqual({ ok: true, checked: 3 });
  });

  test("heads holds the newest stored hash of each organization", async () => {
    const heads = await store.auditChain.heads();
    const chainB = await chainOf(orgB);
    expect(heads.get(orgB)).toBe(chainB[chainB.length - 1]?.event.audit?.hash);
  });

  test("storing the same record twice keeps one row", async () => {
    // The drain signs a copy of the event, so the record is taken from what the sink receives.
    let signed: DrainContext | undefined;
    const drain = createTenantAuditDrain(async (ctx) => {
      signed = ctx;
    });
    await drain(eventFor(6, orgC));
    if (signed === undefined) throw new Error("the sink received no record");
    const hash = signed.event.audit?.hash ?? "";
    await store.auditChain.append(signed);
    await store.auditChain.append(signed);
    const rows = await sql`select count(*)::int as n from audit_chain where hash = ${hash}`;
    expect(rows[0]?.n).toBe(1);
  });
});
