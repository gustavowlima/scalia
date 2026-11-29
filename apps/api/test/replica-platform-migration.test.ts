import { expect, test } from "bun:test";

// spec 003 (FR-011: existing data stays valid). The up is already applied on the test database; the down runs inside a
// transaction that is rolled back, so the test leaves the database as it found it. Refuses any database whose name does not
// end in _test, and runs only when a test database is configured.
const url = process.env.SCALIA_DB_URL ?? "";
const hasDb = url !== "";
if (hasDb && !new URL(url).pathname.slice(1).endsWith("_test")) {
  throw new Error(
    "SCALIA_DB_URL must point at a database whose name ends in _test; refusing to run",
  );
}

const DIR = `${import.meta.dir}/../src/db/migrations/20261128150000_replica_platform_values`;
const COLUMNS = ["command", "run_user", "pids_limit", "image_repository"];

class RolledBack extends Error {}

const presentColumns = async (sql: Bun.SQL): Promise<string[]> => {
  const rows = await sql`
    select column_name from information_schema.columns
    where table_schema = 'public' and table_name in ('service', 'release') and column_name = any(${COLUMNS})
    order by column_name`;
  return rows.map((row: { column_name: string }) => row.column_name);
};

test.skipIf(!hasDb)(
  "the platform columns are nullable: existing rows are not required to have values",
  async () => {
    const sql = new Bun.SQL(url);
    try {
      const rows = await sql`
      select column_name, is_nullable from information_schema.columns
      where table_schema = 'public' and column_name = any(${COLUMNS})`;
      expect(rows.length).toBe(4);
      for (const row of rows as { is_nullable: string }[]) expect(row.is_nullable).toBe("YES");
    } finally {
      await sql.close();
    }
  },
);

test.skipIf(!hasDb)(
  "the down removes the four columns, and the rollback restores them",
  async () => {
    const sql = new Bun.SQL(url);
    const down = await Bun.file(`${DIR}/down.sql`).text();
    try {
      expect((await presentColumns(sql)).length).toBe(4);
      await sql
        .begin(async (tx) => {
          await tx.unsafe(down);
          expect(
            (
              await tx`select count(*)::int as n from information_schema.columns
          where table_schema = 'public' and table_name in ('service', 'release') and column_name = any(${COLUMNS})`
            )[0].n,
          ).toBe(0);
          throw new RolledBack("rollback on purpose");
        })
        .catch((error: unknown) => {
          if (!(error instanceof RolledBack)) throw error;
        });
      expect((await presentColumns(sql)).length).toBe(4);
    } finally {
      await sql.close();
    }
  },
);
