import { describe, expect, test } from "bun:test";
import { Effect, Layer } from "effect";
import {
  RegistrationClaims,
  registrationClaimsMemory,
  registrationClaimsPostgres,
} from "@/agent/registration-claims";
import { PanelDbLive } from "@/db/client";

// The Postgres test writes to the database named by SCALIA_DB_URL, and only when that name ends in _test.
const url = process.env.SCALIA_DB_URL ?? "";
const dbName = url ? new URL(url).pathname.slice(1) : "";
const isTestDb = dbName.endsWith("_test");

// N claims of one hash at once. Exactly one may win.
const race = (hash: string, n: number) =>
  Effect.gen(function* () {
    const port = yield* RegistrationClaims;
    return yield* Effect.all(
      Array.from({ length: n }, () =>
        port.claim({ tokenHash: hash, vmId: crypto.randomUUID(), now: Date.now() }),
      ),
      { concurrency: "unbounded" },
    );
  });

describe("registration claims, in memory", () => {
  test("concurrent claims of one token: exactly one wins, and the claim is visible afterwards", async () => {
    const program = Effect.gen(function* () {
      const won = yield* race("hash-a", 20);
      const port = yield* RegistrationClaims;
      return {
        won,
        claimed: yield* port.isClaimed("hash-a"),
        other: yield* port.isClaimed("hash-b"),
      };
    });
    const result = await Effect.runPromise(program.pipe(Effect.provide(registrationClaimsMemory)));
    expect(result.won.filter(Boolean)).toHaveLength(1);
    expect(result.claimed).toBe(true);
    expect(result.other).toBe(false);
  });
});

// The claim outlives the layer: a second build of the layer (a restart of the panel) still sees the first claim.
test.skipIf(!isTestDb)(
  "registration claims, in Postgres: one winner across concurrent claims and across a restart",
  async () => {
    const sql = new Bun.SQL(url);
    const orgId = crypto.randomUUID();
    const hash = `test-${crypto.randomUUID()}`;
    const dbLayer = Layer.provide(registrationClaimsPostgres, PanelDbLive);
    try {
      await sql`insert into organization (id, name, slug) values (${orgId}, 'claim test', ${`claim-${orgId}`})`;
      await sql`insert into registration_token (id, org_id, hash, expires_at)
        values (${crypto.randomUUID()}, ${orgId}, ${hash}, now() + interval '1 hour')`;

      const won = await Effect.runPromise(race(hash, 10).pipe(Effect.provide(dbLayer)));
      expect(won.filter(Boolean)).toHaveLength(1);

      // A new build of the layer, as after a restart: the token stays claimed.
      const afterRestart = await Effect.runPromise(
        Effect.gen(function* () {
          const port = yield* RegistrationClaims;
          return {
            claimed: yield* port.isClaimed(hash),
            again: yield* port.claim({
              tokenHash: hash,
              vmId: crypto.randomUUID(),
              now: Date.now(),
            }),
          };
        }).pipe(Effect.provide(dbLayer)),
      );
      expect(afterRestart).toEqual({ claimed: true, again: false });
    } finally {
      await sql`delete from registration_claim where token_hash = ${hash}`;
      await sql`delete from registration_token where hash = ${hash}`;
      await sql`delete from organization where id = ${orgId}`;
      await sql.close();
    }
  },
  60_000,
);
