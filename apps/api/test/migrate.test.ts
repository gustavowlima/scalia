import { expect, test } from "bun:test";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Effect, Layer } from "effect";
import { PanelDbLive } from "@/db/client";
import { applyMigrations, pendingMigrations } from "@/db/migrate";

const API_ROOT = join(import.meta.dir, "..");
const MIGRATIONS = join(API_ROOT, "src/db/migrations");

const url = process.env.SCALIA_DB_URL ?? "";
const dbName = url ? new URL(url).pathname.slice(1) : "";
const isTestDb = dbName.endsWith("_test");

const runMigrate = async (env: Record<string, string>) => {
  const child = Bun.spawn([process.execPath, "src/db/migrate.ts"], {
    cwd: API_ROOT,
    env: { PATH: process.env.PATH ?? "", ...env },
    stdout: "pipe",
    stderr: "pipe",
  });
  const [code, stderr] = await Promise.all([child.exited, new Response(child.stderr).text()]);
  return { code, stderr };
};

test("the migrate command refuses without a database URL, with the fix", async () => {
  const { code, stderr } = await runMigrate({});
  expect(code).toBe(1);
  expect(stderr).toContain("refusing to migrate: SCALIA_DB_URL is not set");
  expect(stderr).toContain("fix: Set SCALIA_DB_URL");
});

test("the migrate command refuses when the migrations folder cannot be read, with the fix", async () => {
  const { code, stderr } = await runMigrate({
    SCALIA_DB_URL: "postgresql://nobody@127.0.0.1:1/none_test",
    SCALIA_MIGRATIONS_DIR: join(API_ROOT, "no-such-migrations-folder"),
  });
  expect(code).toBe(1);
  expect(stderr).toContain("the migrations cannot be read from");
  expect(stderr).toContain("fix: Set SCALIA_MIGRATIONS_DIR");
});

// Reads the journal of the _test database only. Applying the real folder is idempotent: on a current database it applies
// nothing. A fake migration in a scratch copy shows up as the one pending name, and nothing is written for it.
test.skipIf(!isTestDb)("pending migrations are the ones the journal does not record", async () => {
  const fs = await import("node:fs/promises");
  const scratch = await fs.mkdtemp(join(tmpdir(), "scalia-migrate-"));
  await fs.cp(MIGRATIONS, scratch, { recursive: true });
  await fs.mkdir(join(scratch, "20990101000000_pending_probe"));
  await fs.writeFile(join(scratch, "20990101000000_pending_probe", "migration.sql"), "select 1;\n");
  try {
    const layer = Layer.provide(PanelDbLive, Layer.empty);
    await Effect.runPromise(applyMigrations(MIGRATIONS).pipe(Effect.provide(layer)));
    const real = await Effect.runPromise(pendingMigrations(MIGRATIONS).pipe(Effect.provide(layer)));
    expect(real).toEqual([]);
    const probe = await Effect.runPromise(pendingMigrations(scratch).pipe(Effect.provide(layer)));
    expect(probe).toEqual(["20990101000000_pending_probe"]);
  } finally {
    await fs.rm(scratch, { recursive: true, force: true });
  }
});
