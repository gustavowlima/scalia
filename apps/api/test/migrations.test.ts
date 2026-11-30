import { expect, test } from "bun:test";

// Destructive: runs down and up. Only runs against a database whose name ends in _test.
const url = process.env.SCALIA_DB_URL ?? "";
const dbName = url ? new URL(url).pathname.slice(1) : "";
const isTestDb = dbName.endsWith("_test");
const apiDir = `${import.meta.dir}/..`;

const tableExists = async (table: string): Promise<boolean> => {
  const sql = new Bun.SQL(url);
  try {
    const rows = await sql`select to_regclass(${`public.${table}`}) as oid`;
    return rows[0]?.oid !== null;
  } finally {
    await sql.close();
  }
};

const countColumn = async (table: string, column: string): Promise<number> => {
  const sql = new Bun.SQL(url);
  try {
    const rows = await sql`select count(*)::int as n from information_schema.columns
      where table_schema = 'public' and table_name = ${table} and column_name = ${column}`;
    return Number(rows[0]?.n);
  } finally {
    await sql.close();
  }
};

const run = async (cmd: Array<string>) => {
  const proc = Bun.spawn(cmd, { cwd: apiDir, env: process.env, stdout: "pipe", stderr: "pipe" });
  const code = await proc.exited;
  if (code !== 0)
    throw new Error(`${cmd.join(" ")} failed: ${await new Response(proc.stderr).text()}`);
};

// The shape of the public schema: every column with its type and nullability. A migration that changes the shape
// must be reverted by its down exactly, so the shape read after down + up is the shape read before.
const schemaShape = async (): Promise<string> => {
  const sql = new Bun.SQL(url);
  try {
    const rows =
      await sql`select table_name, column_name, data_type, is_nullable from information_schema.columns
      where table_schema = 'public' order by table_name, column_name`;
    const columns = rows as Array<{
      table_name: string;
      column_name: string;
      data_type: string;
      is_nullable: string;
    }>;
    return columns
      .map((r) => `${r.table_name}.${r.column_name}:${r.data_type}:${r.is_nullable}`)
      .join("\n");
  } finally {
    await sql.close();
  }
};

// down.ts reverts only the newest migration folder. Its down must change the schema, leave the older tables in place,
// and, once the migration is applied again, restore the schema exactly as it was.
test.skipIf(!isTestDb)(
  "the newest migration goes down and back up, and the earlier tables stay",
  async () => {
    // Start from the fully migrated state, and always leave it migrated, even when an assertion fails.
    await run(["bunx", "drizzle-kit", "migrate"]);
    const before = await schemaShape();
    try {
      await run([process.execPath, "src/db/down.ts"]);
      expect(await schemaShape()).not.toBe(before);
      expect(await tableExists("project_member")).toBe(true);
      expect(await tableExists("apikey")).toBe(true);
      expect(await tableExists("audit_chain")).toBe(true);
      expect(await countColumn("service", "cpu_millicores")).toBe(1);
    } finally {
      await run(["bunx", "drizzle-kit", "migrate"]);
    }
    expect(await schemaShape()).toBe(before);
  },
  120_000,
);

// Spec 005-database-backup-reliability (data-model.md): the backup facts the agent reports. Six columns on managed_database, every one
// nullable and with no default, so the rows that exist stay as they are. last_backup_at and wal_lag_seconds were already there.
test.skipIf(!isTestDb)(
  "managed_database has the six backup facts columns, all nullable and without a default @005-database-backup-reliability @FR-007",
  async () => {
    const sql = new Bun.SQL(url);
    try {
      const rows =
        (await sql`select column_name, data_type, is_nullable, column_default from information_schema.columns
        where table_schema = 'public' and table_name = 'managed_database'
        and column_name in ('last_backup_type', 'archive_failed_count', 'last_archived_at', 'facts_reported_at', 'wal_gap_from', 'wal_gap_to')
        order by column_name`) as Array<{
          column_name: string;
          data_type: string;
          is_nullable: string;
          column_default: string | null;
        }>;
      expect(rows.map((row) => `${row.column_name}:${row.data_type}`)).toEqual([
        "archive_failed_count:integer",
        "facts_reported_at:timestamp with time zone",
        "last_archived_at:timestamp with time zone",
        "last_backup_type:text",
        "wal_gap_from:timestamp with time zone",
        "wal_gap_to:timestamp with time zone",
      ]);
      for (const row of rows) {
        expect(row.is_nullable).toBe("YES");
        expect(row.column_default).toBeNull();
      }
    } finally {
      await sql.close();
    }
  },
);
