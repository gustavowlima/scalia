import { expect, test } from "bun:test";
import { Effect, Schedule } from "effect";
import { runRestoreOperation } from "@/exec/database-restore";
import { fakeHost } from "./support/fake-host";

const SOURCE = "11111111-2222-4333-8444-555555555555";
const RESTORE = "0d6c3f2e-1b7a-4e8d-9c4f-2a5b6c7d8e9f";
const IMAGE = `registry.internal/postgres@sha256:${"b".repeat(64)}`;
const UNIT_PATH = `/etc/containers/systemd/scalia-db-${SOURCE}.container`;
const UNIT_TEXT = `[Container]\nImage=${IMAGE}\nVolume=scalia-db-${SOURCE}:/var/lib/postgresql:idmap\n`;
const SECRETS = Object.fromEntries(
  [
    "POSTGRES_PASSWORD",
    "PGBACKREST_REPO1_S3_KEY",
    "PGBACKREST_REPO1_S3_KEY_SECRET",
    "PGBACKREST_REPO1_CIPHER_PASS",
  ].map((name) => [`/run/scalia/secrets/scalia-db-${SOURCE}/${name}`, "x"]),
);
const host = () => fakeHost(undefined, { [UNIT_PATH]: UNIT_TEXT, ...SECRETS });

test("pitr.restore runs in the source's image, into the restore's own volume, with the target in UTC", async () => {
  const fake = host();
  await Effect.runPromise(
    runRestoreOperation({
      op: "pitr.restore",
      instance: RESTORE,
      source: SOURCE,
      pointInTime: "2026-11-27T22:49:36Z",
    }).pipe(Effect.provide(fake.layer)),
  );
  const [prepare, restore] = fake.calls;
  for (const call of [prepare, restore]) {
    expect(call).toContain(IMAGE);
    expect(call).toContain(`scalia-db-${RESTORE}:/var/lib/postgresql:idmap`);
    expect(call).toContain(`/run/scalia/secrets/scalia-db-${SOURCE}:/run/secrets:ro,U`);
  }
  expect(restore).toContain("--target=2026-11-27 22:49:36+00");
  expect(restore).toContain("--target-action=promote");
  // The running database's own volume is never mounted by a restore.
  expect(JSON.stringify(fake.calls)).not.toContain(`scalia-db-${SOURCE}:/var/lib/postgresql`);
  // Bug restore-nnp-apparmor: with no_new_privs `gosu` hangs under AppArmor, so a restore never ends on Ubuntu 24.04.
  expect(JSON.stringify(fake.calls)).not.toContain("no-new-privileges");
});

// The copy needs the repo for its WAL (restore_command), so it has podman's default network, never a pair bridge.
test("pitr.start runs the copy off the pair bridges and with no WAL archiving", async () => {
  const fake = host();
  await Effect.runPromise(
    runRestoreOperation({ op: "pitr.start", instance: RESTORE, source: SOURCE }).pipe(
      Effect.provide(fake.layer),
    ),
  );
  const start = fake.calls.at(-1) ?? [];
  expect(start.some((arg) => arg.startsWith("--network") || arg.startsWith("--ip"))).toBe(false);
  expect(start.slice(-3)).toEqual(["postgres", "-c", "archive_mode=off"]);
  expect(start).not.toContain("--security-opt=no-new-privileges"); // restore-nnp-apparmor
});

test("pitr.restore for a database that is not on this VM is refused before anything runs", async () => {
  const fake = fakeHost();
  const exit = await Effect.runPromiseExit(
    runRestoreOperation({
      op: "pitr.restore",
      instance: RESTORE,
      source: SOURCE,
      pointInTime: "2026-11-27T22:49:36Z",
    }).pipe(Effect.provide(fake.layer)),
  );
  expect(JSON.stringify(exit)).toContain("has no unit on this VM");
  expect(fake.calls).toEqual([]);
});

test("pitr.switch points the unit at the restored volume, restarts it and takes a full backup", async () => {
  const fake = host();
  await Effect.runPromise(
    runRestoreOperation(
      { op: "pitr.switch", instance: RESTORE, source: SOURCE },
      Schedule.recurs(1),
    ).pipe(Effect.provide(fake.layer)),
  );
  expect(fake.files).toEqual([
    [
      UNIT_PATH,
      `[Container]\nImage=${IMAGE}\nVolume=scalia-db-${RESTORE}:/var/lib/postgresql:idmap\n`,
    ],
  ]);
  expect(fake.calls.map((call) => call.slice(0, 2).join(" "))).toEqual([
    "podman rm",
    "systemctl daemon-reload",
    "systemctl restart",
    "podman exec",
    "podman exec",
  ]);
  expect(fake.calls.at(-1)).toContain("--type=full");
});

test("pitr.discard removes the copy and its volume, never the database's", async () => {
  const fake = host();
  await Effect.runPromise(
    runRestoreOperation({ op: "pitr.discard", instance: RESTORE }).pipe(Effect.provide(fake.layer)),
  );
  expect(fake.calls).toEqual([
    ["podman", "rm", "-f", "-t", "0", `scalia-restore-${RESTORE}`],
    ["podman", "volume", "rm", "-f", `scalia-db-${RESTORE}`],
  ]);
});
