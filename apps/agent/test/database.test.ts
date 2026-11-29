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
    ["systemctl", "daemon-reload"],
    ["systemctl", "start", `${UNIT}.service`],
    // Before bug database-ready-race: pg_isready -U postgres, on the socket the init server also answers.
    ["podman", "exec", UNIT, "pg_isready", "-h", "127.0.0.1", "-U", "postgres"],
    [...exec, "stanza-create"],
    [...exec, "--type=full", "backup"],
  ]);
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
