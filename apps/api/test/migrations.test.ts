import { expect, test } from "bun:test";

// Destructive: runs down and up. Only runs against a database whose name ends in _test.
const url = process.env.SCALIA_DB_URL ?? "";
const dbName = url ? new URL(url).pathname.slice(1) : "";
const isTestDb = dbName.endsWith("_test");
const apiDir = `${import.meta.dir}/..`;

const countTables = async (): Promise<number> => {
  const sql = new Bun.SQL(url);
  try {
    const rows =
      await sql`select count(*)::int as n from information_schema.tables where table_schema = 'public'`;
    return Number(rows[0]?.n);
  } finally {
    await sql.close();
  }
};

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

const columnType = async (table: string, column: string): Promise<string | undefined> => {
  const sql = new Bun.SQL(url);
  try {
    const rows = await sql`select data_type from information_schema.columns
      where table_schema = 'public' and table_name = ${table} and column_name = ${column}`;
    return rows[0]?.data_type;
  } finally {
    await sql.close();
  }
};

// down.ts reverts only the newest migration folder (today: audit_event_text_id, which changes audit_event.id from uuid to
// text). Its down must put the column back to uuid, drop no table, and leave the earlier tables in place.
test.skipIf(!isTestDb)(
  "the newest migration goes down and back up, and the earlier tables stay",
  async () => {
    // Start from the fully migrated state, and always leave it migrated, even when an assertion fails.
    await run(["bunx", "drizzle-kit", "migrate"]);
    const before = await countTables();
    expect(await columnType("audit_event", "id")).toBe("text");
    try {
      await run([process.execPath, "src/db/down.ts"]);
      expect(await countTables()).toBe(before);
      expect(await columnType("audit_event", "id")).toBe("uuid");
      expect(await tableExists("audit_chain")).toBe(true);
      expect(await tableExists("project_member")).toBe(true);
      expect(await tableExists("apikey")).toBe(true);
      expect(await countColumn("service", "cpu_millicores")).toBe(1);
    } finally {
      await run(["bunx", "drizzle-kit", "migrate"]);
    }
    expect(await countTables()).toBe(before);
    expect(await columnType("audit_event", "id")).toBe("text");
    expect(await tableExists("audit_chain")).toBe(true);
  },
  120_000,
);
