import { expect, test } from "bun:test";
import { sql } from "drizzle-orm";
import { Effect } from "effect";
import { makePanelDrizzle, PanelDbLive } from "@/db/client";

// Runs only when a test database is configured (never the production URL).
const hasDb = Boolean(process.env.SCALIA_DB_URL);

test.skipIf(!hasDb)("panel database answers a query through the Effect layer", async () => {
  const program = Effect.gen(function* () {
    const db = yield* makePanelDrizzle;
    return yield* db.execute<{ id: number }>(sql`select 1 as id`);
  });
  const result = await Effect.runPromise(program.pipe(Effect.provide(PanelDbLive)));
  expect(result.rows[0]?.id).toBe(1);
});
