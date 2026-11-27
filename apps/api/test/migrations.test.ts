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

// down.ts reverts only the newest migration folder (today: project_member_apikey, which creates the apikey and
// project_member tables). Its down must drop exactly those two tables and leave the older ones in place.
test.skipIf(!isTestDb)(
  "the newest migration goes down and back up, and the earlier tables stay",
  async () => {
    // Start from the fully migrated state, and always leave it migrated, even when an assertion fails.
    await run(["bunx", "drizzle-kit", "migrate"]);
    const before = await countTables();
    try {
      await run([process.execPath, "src/db/down.ts"]);
      expect(await countTables()).toBe(before - 2);
      expect(await tableExists("project_member")).toBe(false);
      expect(await tableExists("apikey")).toBe(false);
      expect(await countColumn("service", "cpu_millicores")).toBe(1);
    } finally {
      await run(["bunx", "drizzle-kit", "migrate"]);
    }
    expect(await countTables()).toBe(before);
    expect(await tableExists("project_member")).toBe(true);
    expect(await tableExists("apikey")).toBe(true);
  },
  120_000,
);
