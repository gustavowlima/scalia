import { beforeAll, expect, test } from "bun:test";
import { Effect, Schedule } from "effect";
import { asResult, onHost, runCommand, runOperation } from "@/exec/agent-exec";

// Point-in-time restore through the agent's own operations (T068, T071), on a real PostgreSQL 18 with pgBackRest.
// It runs inside the OrbStack test VM (scalia-test), as root, with SCALIA_VM_TESTS=1. The data comes from
// tests/integration/pitr/scenario.sh, which writes three UTC wall times: the first batch plus one second, the second
// batch's commit time, and one minute before that commit (the restore point of the RPO test).
const enabled = process.env.SCALIA_VM_TESTS === "1";
const scripts = `${import.meta.dir}/../../../tests/integration/pitr`;
const port = 55433;
// The RPO the agent promises to a restored copy: the newest commit it keeps is at most this far behind the source.
const RPO_MS = 5 * 60_000;

const runScenario = async (): Promise<void> => {
  const proc = Bun.spawn(["bash", `${scripts}/scenario.sh`], { stdout: "pipe", stderr: "pipe" });
  const code = await proc.exited;
  if (code !== 0)
    throw new Error(`scenario.sh exited ${code}: ${await new Response(proc.stderr).text()}`);
};

// The scenario writes UTC wall time without a zone. The agent takes ISO 8601 in UTC, to the second.
const stampInstant = async (file: string): Promise<string> => {
  const text = (await Bun.file(file).text()).trim();
  return new Date(`${text.replace(" ", "T")}Z`).toISOString().replace(/\.\d{3}Z$/, "Z");
};

const sqlOnRestored = async (instance: string, query: string): Promise<string> => {
  const result = await onHost(
    runCommand([
      "runuser",
      "-u",
      "postgres",
      "--",
      "psql",
      "-h",
      `/run/scalia/pg-${instance}`,
      "-p",
      String(port),
      "-U",
      "postgres",
      "-d",
      "scalia_test",
      "-X",
      "-Atc",
      query,
    ]),
  );
  if (result.exitCode !== 0) throw new Error(`query failed: ${result.output}`);
  return result.output.trim();
};

// Restores `instance` to `pointInTime`, serves it, and waits until it answers queries. The restored server refuses
// connections until it is promoted, so the check is retried, as the API's restore driver does.
const restoreAndServe = async (instance: string, pointInTime: string): Promise<void> => {
  const restored = await onHost(
    asResult(runOperation({ op: "pitr.restore", instance, stanza: "main", pointInTime })),
  );
  if (!restored.ok) throw new Error(`pitr.restore refused: ${restored.error.cause}`);
  const started = await onHost(asResult(runOperation({ op: "pitr.start", instance, port })));
  if (!started.ok) throw new Error(`pitr.start refused: ${started.error.cause}`);
  const checked = await onHost(
    runOperation({ op: "pitr.check", instance, port }).pipe(
      Effect.retry({ times: 59, schedule: Schedule.spaced("1 second") }),
      Effect.as(true),
    ),
  );
  expect(checked).toBe(true);
};

// Stops the restored server and removes its data: nothing of the copy stays on the VM.
const discardRestore = async (instance: string): Promise<void> => {
  const stopped = await onHost(asResult(runOperation({ op: "pitr.stop", instance })));
  expect(stopped.ok).toBe(true);
  const discarded = await onHost(asResult(runOperation({ op: "pitr.discard", instance })));
  expect(discarded.ok).toBe(true);
  const dataDir = `/var/lib/scalia-exec/restores/${instance}`;
  expect((await onHost(runCommand(["test", "-e", dataDir]))).exitCode).not.toBe(0);
};

beforeAll(async () => {
  if (!enabled) return;
  await onHost(runCommand(["mkdir", "-p", "/run/scalia"]));
  await runScenario();
}, 300_000);

test.skipIf(!enabled)(
  "the agent restores to a point in time, serves the restored copy, and discards it",
  async () => {
    const instance = crypto.randomUUID();
    await restoreAndServe(instance, await stampInstant("/root/pitr-target.txt"));

    // Rows 1..100 were committed before the target; rows 101..150 after it are not in the restored copy.
    expect(await sqlOnRestored(instance, "select count(*) from pitr_probe")).toBe("100");
    expect(await sqlOnRestored(instance, "select max(id) from pitr_probe")).toBe("100");

    await discardRestore(instance);
  },
  300_000,
);

test.skipIf(!enabled)(
  "a restore to one minute before a commit keeps the commits up to that minute, and loses at most the RPO",
  async () => {
    const instance = crypto.randomUUID();
    const minute = await stampInstant("/root/pitr-minute-target.txt");
    const lastCommit = await stampInstant("/root/pitr-last-commit.txt");
    // The restore point is exactly one minute before the second batch's commit.
    expect(Date.parse(lastCommit) - Date.parse(minute)).toBe(60_000);

    await restoreAndServe(instance, minute);

    // Batch 1 committed before the point and is kept; batch 2 committed after it is not in the copy.
    expect(await sqlOnRestored(instance, "select count(*) from pitr_probe")).toBe("100");
    expect(await sqlOnRestored(instance, "select max(id) from pitr_probe")).toBe("100");

    // The loss is the gap between the source's newest commit and the copy's newest commit (RPO, at most 5 minutes).
    const newestKept = await sqlOnRestored(
      instance,
      "select floor(extract(epoch from max(at)))::bigint from pitr_probe",
    );
    const lossMs = Date.parse(lastCommit) - Number(newestKept) * 1000;
    expect(lossMs).toBeGreaterThan(0);
    expect(lossMs).toBeLessThanOrEqual(RPO_MS);

    await discardRestore(instance);
  },
  300_000,
);
