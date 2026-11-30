import { expect, test } from "bun:test";
import { Effect } from "effect";
import { refreshDatabaseConfigs } from "@/exec/database";
import {
  configPathOf,
  DATABASE_ROOT,
  parsePgbackrestRepo,
  renderPgbackrestConfig,
} from "@/exec/postgres";
import { fakeHost } from "./support/fake-host";

// The start-up pass of agent-exec (spec 005-database-backup-reliability, FR-006): a database created before the change gets the new
// pgBackRest options without being recreated. The options live in pgbackrest.conf, not in the unit, so nothing restarts.
const A = "11111111-2222-4333-8444-555555555555";
const B = "22222222-3333-4444-8555-666666666666";
const C = "33333333-4444-4555-8666-777777777777";
// With no answer from df the cap is the minimum, 1 GiB.
const QUEUE = 1024;
const FOUR_CPUS = "processor : 0\nprocessor : 1\nprocessor : 2\nprocessor : 3\n";
const repo = {
  endpoint: "s3.example.com",
  port: 443,
  bucket: "acme-backups",
  region: "us-east-1",
  uriStyle: "path",
  path: "/acme/shop/prod/db-1",
} as const;

const before = () =>
  Bun.file(new URL("./fixtures/backup/pgbackrest-before.conf", import.meta.url)).text();
const pass = (fake: ReturnType<typeof fakeHost>) =>
  Effect.runPromise(refreshDatabaseConfigs.pipe(Effect.provide(fake.layer)));

test("the config the renderer wrote before this change is read back into the same repository @005-database-backup-reliability @FR-006", async () => {
  expect(parsePgbackrestRepo(await before())).toEqual(repo);
  expect(parsePgbackrestRepo(renderPgbackrestConfig(repo, 4, QUEUE))).toEqual(repo);
  expect(parsePgbackrestRepo("not a pgbackrest config\n")).toBeUndefined();
  expect(parsePgbackrestRepo("[global]\nrepo1-type=s3\n")).toBeUndefined();
});

test("the pass rewrites only each database's pgbackrest.conf, and runs no command @005-database-backup-reliability @FR-006", async () => {
  const fake = fakeHost(
    undefined,
    { "/proc/cpuinfo": FOUR_CPUS, [configPathOf(A)]: await before() },
    {},
    // B is a preview database with no backups: its directory has no pgbackrest.conf.
    { [DATABASE_ROOT]: [A, B] },
  );
  await pass(fake);
  // The unit file, the volume and the repository are not touched: one write, the config, and no systemctl or podman call.
  expect(fake.files.map(([path]) => path)).toEqual([configPathOf(A)]);
  expect(fake.files[0]?.[1]).toBe(renderPgbackrestConfig(repo, 4, QUEUE));
  expect(fake.files[0]?.[1]).toContain("repo1-bundle=y");
  // The only command is df, asking for the free space that sizes the cap of a database that has none yet.
  expect(fake.calls).toEqual([["df", "-B1", "--output=avail", "/var/lib/containers"]]);
  expect(fake.writtenModes).toEqual([[configPathOf(A), 0o644]]);
});

test("a second pass changes nothing, and asks df nothing, because the cap is already in the file @005-database-backup-reliability @FR-006", async () => {
  const fake = fakeHost(
    undefined,
    { "/proc/cpuinfo": FOUR_CPUS, [configPathOf(A)]: renderPgbackrestConfig(repo, 4, 7168) },
    {},
    { [DATABASE_ROOT]: [A] },
  );
  await pass(fake);
  // The cap of 7168 MiB, which the first pass chose from the free space then, is kept: a later pass does not move it.
  expect(fake.files).toEqual([]);
  expect(fake.calls).toEqual([]);
});

test("the cap of a database is sized from the free space of the volumes the first time @005-database-backup-reliability @FR-015", async () => {
  const fake = fakeHost(
    () => ({ exitCode: 0, output: "Avail\n34359738368\n" }),
    { "/proc/cpuinfo": FOUR_CPUS, [configPathOf(A)]: await before() },
    {},
    { [DATABASE_ROOT]: [A] },
  );
  await pass(fake);
  // 32 GiB free: a quarter is 8 GiB.
  expect(fake.files[0]?.[1]).toBe(renderPgbackrestConfig(repo, 4, 8192));
});

test("a config the pass cannot read is left alone and does not stop the others @005-database-backup-reliability @FR-006", async () => {
  const fake = fakeHost(
    undefined,
    {
      "/proc/cpuinfo": FOUR_CPUS,
      [configPathOf(A)]: await before(),
      [configPathOf(C)]: "someone edited this by hand\n",
    },
    {},
    { [DATABASE_ROOT]: [C, A] },
  );
  await pass(fake);
  expect(fake.files.map(([path]) => path)).toEqual([configPathOf(A)]);
});

test("with no /proc/cpuinfo the pass still runs, with one process @005-database-backup-reliability @FR-006", async () => {
  const fake = fakeHost(
    undefined,
    { [configPathOf(A)]: await before() },
    {},
    {
      [DATABASE_ROOT]: [A],
    },
  );
  await pass(fake);
  expect(fake.files[0]?.[1]).toBe(renderPgbackrestConfig(repo, 1, QUEUE));
});
