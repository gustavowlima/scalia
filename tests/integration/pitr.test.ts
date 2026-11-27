import { expect, test } from "bun:test";

// Point-in-time restore (T071) on a real PostgreSQL with pgBackRest archiving. It runs only inside the OrbStack test VM,
// as root, with SCALIA_VM_TESTS=1 (see tests/integration/pitr/*.sh for the VM it expects).
const enabled = process.env.SCALIA_VM_TESTS === "1";
const scripts = `${import.meta.dir}/pitr`;

const runScript = async (name: string): Promise<string> => {
  const proc = Bun.spawn(["bash", `${scripts}/${name}`], { stdout: "pipe", stderr: "pipe" });
  const [stdout, stderr, code] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]);
  if (code !== 0) throw new Error(`${name} exited ${code}: ${stderr}`);
  return stdout;
};

test.skipIf(!enabled)(
  "a point-in-time restore keeps the rows committed before the target and none after it",
  async () => {
    const scenario = await runScript("scenario.sh");
    expect(scenario).toContain("source rows: 150");

    const restored = await runScript("restore.sh");
    // Rows 1..100 were committed before the target; rows 101..150 after it.
    expect(restored).toContain("restored: 100|100");
    // The restored instance was promoted, so it accepts writes.
    expect(restored).toContain("in recovery: f");
    expect(restored).toContain("source: 150");
  },
  300_000,
);
