import { expect, test } from "bun:test";
import { Effect, Layer } from "effect";
import { ExpectedOsDigest } from "@/agent/boot-report";
import { expectedOsDigestPostgres } from "@/agent/expected-os-digest";
import { PanelDbLive } from "@/db/client";

// The Postgres test writes to the database named by SCALIA_DB_URL, and only when that name ends in _test.
const url = process.env.SCALIA_DB_URL ?? "";
const dbName = url ? new URL(url).pathname.slice(1) : "";
const isTestDb = dbName.endsWith("_test");

const digest = `sha256:${"e".repeat(64)}`;

test.skipIf(!isTestDb)(
  "the expected digest is recorded on the VM row and read back; a VM with none reads null",
  async () => {
    const sql = new Bun.SQL(url);
    const orgId = crypto.randomUUID();
    const vmId = crypto.randomUUID();
    const dbLayer = Layer.provide(expectedOsDigestPostgres, PanelDbLive);
    try {
      await sql`insert into organization (id, name, slug) values (${orgId}, 'digest test', ${`digest-${orgId}`})`;
      await sql`insert into vm (id, org_id, name, roles, state)
        values (${vmId}, ${orgId}, 'digest vm', '["worker"]', 'registering')`;
      const absentId = crypto.randomUUID();
      await sql`insert into vm (id, org_id, name, roles, state)
        values (${absentId}, ${orgId}, 'no digest vm', '["worker"]', 'registering')`;

      const program = Effect.gen(function* () {
        const port = yield* ExpectedOsDigest;
        yield* port.record(vmId, digest);
        return {
          recorded: yield* port.digestOf(vmId),
          none: yield* port.digestOf(absentId),
        };
      });
      const result = await Effect.runPromise(program.pipe(Effect.provide(dbLayer)));
      expect(result).toEqual({ recorded: digest, none: null });
    } finally {
      await sql`delete from vm where org_id = ${orgId}`;
      await sql`delete from organization where id = ${orgId}`;
      await sql.close();
    }
  },
);
