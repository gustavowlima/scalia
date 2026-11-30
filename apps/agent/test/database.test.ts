import { expect, test } from "bun:test";
import type { DbCreateOperation } from "@scalia/contracts";
import { Effect, Schedule } from "effect";
import { createDatabase } from "@/exec/database";
import { fakeHost } from "./support/fake-host";

const INSTANCE = "11111111-2222-4333-8444-555555555555";
const UNIT = `scalia-db-${INSTANCE}`;
const op: DbCreateOperation = {
  op: "db.create",
  instance: INSTANCE,
  image: `registry.internal/postgres@sha256:${"b".repeat(64)}`,
  network: "prod-data",
  ip: "10.96.0.50",
  memoryMb: 1024,
  pidsLimit: 256,
  repo: {
    endpoint: "s3.example.com",
    port: 443,
    bucket: "acme-backups",
    region: "us-east-1",
    uriStyle: "path",
    path: "/acme/shop/prod/db-1",
  },
};
const SECRETS = Object.fromEntries(
  [
    "POSTGRES_PASSWORD",
    "PGBACKREST_REPO1_S3_KEY",
    "PGBACKREST_REPO1_S3_KEY_SECRET",
    "PGBACKREST_REPO1_CIPHER_PASS",
  ].map((name) => [`/run/scalia/secrets/${UNIT}/${name}`, "x"]),
);
const NO_WAIT = Schedule.recurs(3);

test("db.create writes the config and unit, starts the instance, waits for it, then creates the stanza and the first full backup", async () => {
  const host = fakeHost(undefined, SECRETS);
  await Effect.runPromise(createDatabase(op, NO_WAIT).pipe(Effect.provide(host.layer)));
  expect(host.files.map(([path]) => path)).toEqual([
    `/var/lib/scalia-exec/databases/${INSTANCE}/pgbackrest.conf`,
    `/etc/containers/systemd/${UNIT}.container`,
  ]);
  const exec = [
    "podman",
    "exec",
    UNIT,
    "scalia-pg",
    "gosu",
    "postgres",
    "pgbackrest",
    "--stanza=main",
  ];
  expect(host.calls).toEqual([
    // Spec 005-database-backup-reliability (FR-015): the free space of the volumes sizes the cap of the WAL queue in the config.
    ["df", "-B1", "--output=avail", "/var/lib/containers"],
    ["systemctl", "daemon-reload"],
    ["systemctl", "start", `${UNIT}.service`],
    // Before bug database-ready-race: pg_isready -U postgres, on the socket the init server also answers.
    ["podman", "exec", UNIT, "pg_isready", "-h", "127.0.0.1", "-U", "postgres"],
    [...exec, "stanza-create"],
    // Postgres tried to archive its first segments before the stanza existed, failed three times and slept for a minute; a new segment
    // wakes the archiver, so the first backup does not wait for it (found on a real Postgres, spec 005-database-backup-reliability).
    [
      "podman",
      "exec",
      UNIT,
      "psql",
      "-U",
      "postgres",
      "-X",
      "-At",
      "-c",
      "checkpoint",
      "-c",
      "select pg_switch_wal()",
    ],
    [...exec, "--type=full", "backup"],
  ]);
});

test("db.create wakes the WAL archiver after the stanza exists and before the first full backup", async () => {
  const host = fakeHost(undefined, SECRETS);
  await Effect.runPromise(createDatabase(op, NO_WAIT).pipe(Effect.provide(host.layer)));
  const at = (match: (argv: ReadonlyArray<string>) => boolean) => host.calls.findIndex(match);
  const stanza = at((argv) => argv.includes("stanza-create"));
  const wake = at((argv) => argv.includes("select pg_switch_wal()"));
  const backup = at((argv) => argv.includes("--type=full"));
  expect(stanza).toBeGreaterThan(-1);
  expect(wake).toBeGreaterThan(stanza);
  expect(backup).toBeGreaterThan(wake);
});

test("a wake that fails refuses db.create with its cause, before any backup is taken", async () => {
  const host = fakeHost(
    (argv) =>
      argv.includes("select pg_switch_wal()")
        ? { exitCode: 2, output: "psql: could not connect" }
        : { exitCode: 0, output: "" },
    SECRETS,
  );
  const exit = await Effect.runPromiseExit(
    createDatabase(op, NO_WAIT).pipe(Effect.provide(host.layer)),
  );
  expect(JSON.stringify(exit)).toContain("could not connect");
  expect(host.calls.some((argv) => argv.includes("--type=full"))).toBe(false);
});

test("db.create without the delivered secrets writes nothing and names the missing ones", async () => {
  const host = fakeHost();
  const exit = await Effect.runPromiseExit(
    createDatabase(op, NO_WAIT).pipe(Effect.provide(host.layer)),
  );
  expect(JSON.stringify(exit)).toContain("POSTGRES_PASSWORD");
  expect(host.files).toEqual([]);
  expect(host.calls).toEqual([]);
});

test("db.create waits again while the instance does not answer, and refuses when it never does", async () => {
  const host = fakeHost(
    (args) =>
      args[3] === "pg_isready"
        ? { exitCode: 2, output: "no response" }
        : { exitCode: 0, output: "" },
    SECRETS,
  );
  const exit = await Effect.runPromiseExit(
    createDatabase(op, NO_WAIT).pipe(Effect.provide(host.layer)),
  );
  expect(JSON.stringify(exit)).toContain("did not answer in time");
  expect(host.calls.filter((args) => args[3] === "pg_isready")).toHaveLength(4);
  expect(host.calls.some((args) => args.includes("stanza-create"))).toBe(false);
});

test("a refused stanza names the storage connection to check", async () => {
  const host = fakeHost(
    (args) =>
      args.includes("stanza-create")
        ? { exitCode: 1, output: "HTTP 403" }
        : { exitCode: 0, output: "" },
    SECRETS,
  );
  const exit = await Effect.runPromiseExit(
    createDatabase(op, NO_WAIT).pipe(Effect.provide(host.layer)),
  );
  expect(JSON.stringify(exit)).toContain("check the storage connection");
  expect(host.calls.some((args) => args.includes("backup"))).toBe(false);
});

// Bug database-ready-race: the image's entrypoint runs a temporary server on the unix socket only while it initializes, and
// pg_isready on the socket answered ready during it, so the stanza could be created against a server about to shut down. The
// real server listens on TCP, so readiness is asked over TCP.
test("db.create asks for readiness over TCP, which only the real server answers", async () => {
  const host = fakeHost(undefined, SECRETS);
  await Effect.runPromise(createDatabase(op, NO_WAIT).pipe(Effect.provide(host.layer)));
  expect(host.calls).toContainEqual([
    "podman",
    "exec",
    UNIT,
    "pg_isready",
    "-h",
    "127.0.0.1",
    "-U",
    "postgres",
  ]);
});

test("a preview db.create with no repo needs only the password, writes no pgBackRest config and takes no backup", async () => {
  const { repo: _repo, ...preview } = op;
  const host = fakeHost(undefined, { [`/run/scalia/secrets/${UNIT}/POSTGRES_PASSWORD`]: "x" });
  await Effect.runPromise(createDatabase(preview, NO_WAIT).pipe(Effect.provide(host.layer)));
  expect(host.files.map(([path]) => path)).toEqual([`/etc/containers/systemd/${UNIT}.container`]);
  expect(host.calls.some((args) => args.includes("pgbackrest"))).toBe(false);
});

// Spec 005-database-backup-reliability: with asynchronous archiving, the background archive-push holds the stanza's archive lock while it
// tries WAL that Postgres produced before the stanza existed, and stanza-create cannot get it ([050]). The lock is free again between two
// runs of the push, and stanza-create is idempotent, so it is tried again while the answer is that lock. Seen against the Magalu store.
const LOCKED = {
  exitCode: 50,
  output:
    "P00  ERROR: [050]: unable to acquire lock on file '/tmp/pgbackrest/main-archive-1.lock': Resource temporarily unavailable\n" +
    "HINT: is another pgBackRest process running?",
};

test("db.create tries stanza-create again while the archive lock is taken, then goes on @005-database-backup-reliability @FR-015", async () => {
  let attempts = 0;
  const host = fakeHost((argv) => {
    if (!argv.includes("stanza-create")) return { exitCode: 0, output: "" };
    attempts += 1;
    return attempts <= 2 ? LOCKED : { exitCode: 0, output: "" };
  }, SECRETS);
  await Effect.runPromise(
    createDatabase(op, NO_WAIT, Schedule.recurs(5)).pipe(Effect.provide(host.layer)),
  );
  expect(attempts).toBe(3);
  // The backup came after the stanza exists, and only once.
  expect(host.calls.filter((argv) => argv.includes("--type=full"))).toHaveLength(1);
});

test("db.create refuses with the lock's cause when it never frees, and does not take a backup @005-database-backup-reliability @FR-015", async () => {
  const host = fakeHost(
    (argv) => (argv.includes("stanza-create") ? LOCKED : { exitCode: 0, output: "" }),
    SECRETS,
  );
  const exit = await Effect.runPromiseExit(
    createDatabase(op, NO_WAIT, Schedule.recurs(2)).pipe(Effect.provide(host.layer)),
  );
  expect(JSON.stringify(exit)).toContain("[050]");
  expect(host.calls.filter((argv) => argv.includes("stanza-create"))).toHaveLength(3);
  expect(host.calls.some((argv) => argv.includes("--type=full"))).toBe(false);
});

test("a stanza-create that fails for another reason is not tried again @005-database-backup-reliability @FR-015", async () => {
  const host = fakeHost(
    (argv) =>
      argv.includes("stanza-create")
        ? {
            exitCode: 47,
            output: "P00  ERROR: [047]: unable to access the repository: 403 Forbidden",
          }
        : { exitCode: 0, output: "" },
    SECRETS,
  );
  const exit = await Effect.runPromiseExit(
    createDatabase(op, NO_WAIT, Schedule.recurs(5)).pipe(Effect.provide(host.layer)),
  );
  expect(JSON.stringify(exit)).toContain("403 Forbidden");
  expect(host.calls.filter((argv) => argv.includes("stanza-create"))).toHaveLength(1);
});
