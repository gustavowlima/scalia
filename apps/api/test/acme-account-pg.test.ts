import { describe, expect, test } from "bun:test";
import { Effect } from "effect";
import type { KeyBytes } from "@/crypto/envelope";
import { AcmeFailure } from "@/domains/acme";
import { ensureAccountKey } from "@/domains/acme-account";
import { AcmeAccountPgLive } from "@/domains/acme-account-pg";

// Runs only when a test database is configured. Refuses any database whose name does not end in _test.
const url = process.env.SCALIA_DB_URL ?? "";
const hasDb = url !== "";
if (hasDb && !new URL(url).pathname.slice(1).endsWith("_test")) {
  throw new Error(
    "SCALIA_DB_URL must point at a database whose name ends in _test; refusing to run",
  );
}

const kekOf = (fill: number): KeyBytes => new Uint8Array(32).fill(fill) as KeyBytes;

describe.skipIf(!hasDb)("ACME account rows in Postgres", () => {
  // Each test uses its own directory URL, so the rows never meet another test's rows.
  const directoryFor = (suffix: string) => `https://acme-pg.${suffix}.example.test/directory`;

  test("a key created through the adapter opens again on the next use", async () => {
    const directory = directoryFor(`roundtrip-${crypto.randomUUID()}`);
    const sql = new Bun.SQL(url);
    try {
      const first = await Effect.runPromise(
        ensureAccountKey({ directoryUrl: directory, kek: kekOf(21) }).pipe(
          Effect.provide(AcmeAccountPgLive),
        ),
      );
      const second = await Effect.runPromise(
        ensureAccountKey({ directoryUrl: directory, kek: kekOf(21) }).pipe(
          Effect.provide(AcmeAccountPgLive),
        ),
      );
      expect(second).toEqual(first);
      const [row] =
        await sql`select wrapped_dek from acme_account where directory_url = ${directory}`;
      expect(row?.wrapped_dek).not.toBeNull();
    } finally {
      await sql`delete from acme_account where directory_url = ${directory}`;
      await sql.close();
    }
  });

  test("a row written without a wrapped DEK is refused with its cause and fix, and no key is written over it", async () => {
    const directory = directoryFor(`legacy-${crypto.randomUUID()}`);
    const sql = new Bun.SQL(url);
    try {
      // The shape of a row written before the wrapped_dek column existed.
      await sql`insert into acme_account (directory_url, ciphertext, nonce) values (${directory}, 'AAAA', 'AAAA')`;
      const refusal = await Effect.runPromise(
        Effect.flip(
          ensureAccountKey({ directoryUrl: directory, kek: kekOf(22) }).pipe(
            Effect.provide(AcmeAccountPgLive),
          ),
        ),
      );
      // The flip covers the store's SQL errors too, so the refusal is narrowed to AcmeFailure before its fields are read.
      if (!(refusal instanceof AcmeFailure)) throw refusal;
      expect(refusal.cause).toContain("no usable wrapped data key");
      expect(refusal.fix).toContain("Delete the acme_account row");
      const [row] =
        await sql`select ciphertext from acme_account where directory_url = ${directory}`;
      expect(row?.ciphertext).toBe("AAAA");
    } finally {
      await sql`delete from acme_account where directory_url = ${directory}`;
      await sql.close();
    }
  });
});
