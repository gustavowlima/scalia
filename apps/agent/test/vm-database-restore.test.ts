import { afterAll, expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import type { AgentOperation } from "@scalia/contracts";
import { Effect, Schedule } from "effect";
import { asResult, onHost, runCommand, runOperation } from "@/exec/agent-exec";

// Point-in-time restore of a managed database through the agent's operations (T068): db.create, two batches with a point
// between them, pitr.restore to that point, the copy checked, pitr.switch, then a second restore discarded. It runs inside the
// OrbStack VM (scalia-spike), as root, with SCALIA_VM_TESTS=1 and the settings vm-database.test.ts describes.
const enabled = process.env.SCALIA_VM_TESTS === "1";
const source = crypto.randomUUID();
const restored = crypto.randomUUID();
const discarded = crypto.randomUUID();
const unit = `scalia-db-${source}`;
const [endpoint = "", port = "443"] = (process.env.SCALIA_DB_TEST_S3 ?? "").split(":");
// The bucket and region default to the OrbStack store; a real provider's come from SCALIA_DB_TEST_BUCKET and _REGION.
const bucket = process.env.SCALIA_DB_TEST_BUCKET ?? "scalia-backups";
const region = process.env.SCALIA_DB_TEST_REGION ?? "us-east-1";
// A remote S3 takes minutes per backup and restore (one object per file): the Magalu run needed about 17 minutes in all.
const TEST_TIMEOUT_MS = Number(process.env.SCALIA_VM_TEST_TIMEOUT_MS ?? 600_000);

const run = (args: ReadonlyArray<string>) => onHost(runCommand([...args]));
const operate = async (op: AgentOperation) => {
  const outcome = await onHost(asResult(runOperation(op)));
  if (!outcome.ok) throw new Error(`${op.op} refused: ${outcome.error.cause}`);
};
const sqlIn = async (container: string, query: string): Promise<string> => {
  const result = await run([
    "podman",
    "exec",
    container,
    "psql",
    "-U",
    "postgres",
    "-X",
    "-Atc",
    query,
  ]);
  if (result.exitCode !== 0) throw new Error(`query failed: ${result.output}`);
  return result.output.trim();
};

afterAll(async () => {
  if (!enabled) return;
  for (const args of [
    ["podman", "rm", "-f", "-t", "0", `scalia-restore-${restored}`, `scalia-restore-${discarded}`],
    ["systemctl", "stop", `${unit}.service`],
    ["rm", "-f", `/etc/containers/systemd/${unit}.container`],
    ["systemctl", "daemon-reload"],
    ["podman", "volume", "rm", "-f", unit, `scalia-db-${restored}`, `scalia-db-${discarded}`],
    ["rm", "-rf", `/run/scalia/secrets/${unit}`, `/var/lib/scalia-exec/databases/${source}`],
  ])
    await run(args);
});

test.skipIf(!enabled)(
  "a database restored to a point between two batches keeps the first, and pitr.switch makes the copy the database",
  async () => {
    const dir = `/run/scalia/secrets/${unit}`;
    mkdirSync(dir, { recursive: true });
    for (const [name, value] of Object.entries({
      POSTGRES_PASSWORD: crypto.randomUUID(),
      PGBACKREST_REPO1_S3_KEY: process.env.SCALIA_DB_TEST_KEY ?? "",
      PGBACKREST_REPO1_S3_KEY_SECRET: process.env.SCALIA_DB_TEST_SECRET ?? "",
      PGBACKREST_REPO1_CIPHER_PASS: crypto.randomUUID(),
    }))
      writeFileSync(`${dir}/${name}`, value, { mode: 0o400 });
    await operate({
      op: "db.create",
      instance: source,
      image: process.env.SCALIA_DB_TEST_IMAGE ?? "",
      network: "scalia-pgtest",
      ip: "10.89.50.13",
      memoryMb: 512,
      pidsLimit: 256,
      repo: {
        endpoint,
        port: Number(port),
        bucket,
        region,
        uriStyle: "path",
        path: `/test-org/test-project/test-env/${source}`,
      },
    });

    await sqlIn(unit, "create table rows (n int); insert into rows select generate_series(1, 100)");
    await Bun.sleep(2000);
    const point = await sqlIn(
      unit,
      `select to_char(now() at time zone 'utc', 'YYYY-MM-DD"T"HH24:MI:SS"Z"')`,
    );
    await Bun.sleep(2000);
    await sqlIn(unit, "insert into rows select generate_series(101, 150)");
    // pgBackRest's check switches the WAL segment and waits until it is archived: both batches are in the repo.
    await operate({ op: "db.backupCheck", instance: source });

    await operate({ op: "pitr.restore", instance: restored, source, pointInTime: point });
    await operate({ op: "pitr.start", instance: restored, source });
    await onHost(
      runOperation({ op: "pitr.check", instance: restored }).pipe(
        Effect.retry({ times: 59, schedule: Schedule.spaced("1 second") }),
      ),
    );
    expect(await sqlIn(`scalia-restore-${restored}`, "select count(*) from rows")).toBe("100");
    expect(await sqlIn(unit, "select count(*) from rows")).toBe("150");

    await operate({ op: "pitr.switch", instance: restored, source });
    expect(await sqlIn(unit, "select count(*) from rows")).toBe("100");

    // A second restore, discarded: its copy and its volume are gone, and the database keeps running as it was.
    await operate({ op: "pitr.restore", instance: discarded, source, pointInTime: point });
    await operate({ op: "pitr.discard", instance: discarded });
    expect((await run(["podman", "volume", "exists", `scalia-db-${discarded}`])).exitCode).not.toBe(
      0,
    );
    expect(await sqlIn(unit, "select count(*) from rows")).toBe("100");
  },
  TEST_TIMEOUT_MS,
);
