import { beforeAll, expect, test } from "bun:test";
import { createSystemExecutor, runOperation } from "@/exec/agent-exec";

// Point-in-time restore through the agent's own operations (T068, T071), on a real PostgreSQL 18 with pgBackRest.
// It runs inside the OrbStack test VM (scalia-test), as root, with SCALIA_VM_TESTS=1. The data comes from
// tests/integration/pitr/scenario.sh, which writes the target time to /root/pitr-target.txt.
const enabled = process.env.SCALIA_VM_TESTS === "1";
const executor = createSystemExecutor();
const scripts = `${import.meta.dir}/../../../tests/integration/pitr`;
const instance = crypto.randomUUID();
const port = 55433;
const dataDir = `/var/lib/scalia/restores/${instance}`;

const runScenario = async (): Promise<void> => {
  const proc = Bun.spawn(["bash", `${scripts}/scenario.sh`], { stdout: "pipe", stderr: "pipe" });
  const code = await proc.exited;
  if (code !== 0)
    throw new Error(`scenario.sh exited ${code}: ${await new Response(proc.stderr).text()}`);
};

// The scenario writes the target as UTC wall time, without a zone. The agent takes ISO 8601 in UTC, to the second.
const targetInstant = async (): Promise<string> => {
  const text = (await Bun.file("/root/pitr-target.txt").text()).trim();
  return new Date(`${text.replace(" ", "T")}Z`).toISOString().replace(/\.\d{3}Z$/, "Z");
};

const sqlOnRestored = async (query: string): Promise<string> => {
  const result = await executor.run([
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
  ]);
  if (result.exitCode !== 0) throw new Error(`query failed: ${result.output}`);
  return result.output.trim();
};

beforeAll(async () => {
  if (!enabled) return;
  await executor.run(["mkdir", "-p", "/run/scalia"]);
  await runScenario();
}, 300_000);

test.skipIf(!enabled)(
  "the agent restores to a point in time, serves the restored copy, and discards it",
  async () => {
    const pointInTime = await targetInstant();

    const restored = await runOperation(
      { op: "pitr.restore", instance, stanza: "main", pointInTime },
      executor,
    );
    expect(restored.ok).toBe(true);

    const started = await runOperation({ op: "pitr.start", instance, port }, executor);
    expect(started.ok).toBe(true);

    // A restored server refuses connections until it has replayed its WAL and been promoted. The caller retries the
    // check, as the API's restore driver does; the agent answers each check once.
    let checked = await runOperation({ op: "pitr.check", instance, port }, executor);
    for (let attempt = 0; attempt < 60 && !checked.ok; attempt++) {
      await Bun.sleep(1000);
      checked = await runOperation({ op: "pitr.check", instance, port }, executor);
    }
    expect(checked.ok).toBe(true);

    // Rows 1..100 were committed before the target; rows 101..150 after it are not in the restored copy.
    expect(await sqlOnRestored("select count(*) from pitr_probe")).toBe("100");
    expect(await sqlOnRestored("select max(id) from pitr_probe")).toBe("100");

    const stopped = await runOperation({ op: "pitr.stop", instance }, executor);
    expect(stopped.ok).toBe(true);
    const discarded = await runOperation({ op: "pitr.discard", instance }, executor);
    expect(discarded.ok).toBe(true);
    expect((await executor.run(["test", "-e", dataDir])).exitCode).not.toBe(0);
  },
  300_000,
);
