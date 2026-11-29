import { expect, test } from "bun:test";
import { join } from "node:path";
import { BunServices } from "@effect/platform-bun";
import { Effect, Layer } from "effect";
import { PanelDbLive } from "@/db/client";
import { AGENT_CA_REFUSAL, preflight, readStartupConfig } from "@/index";

const API_ROOT = join(import.meta.dir, "..");

const complete = {
  SCALIA_DB_URL: "postgres://panel:unused@127.0.0.1:5432/scalia_test",
  BETTER_AUTH_SECRET: "x".repeat(40),
  BETTER_AUTH_URL: "https://panel.example.com",
  SCALIA_AGENT_CA_CERT: "/run/secrets/agent-ca.pem",
  SCALIA_AGENT_CA_KEY: "/run/secrets/agent-ca-key.pem",
  SCALIA_KEK_FILE: "/run/secrets/kek",
};

test("the startup settings name each missing required variable with its fix", () => {
  const read = readStartupConfig({});
  expect(read.ok).toBe(false);
  if (read.ok) return;
  const causes = read.refusals.map((refusal) => refusal.cause).join("\n");
  for (const name of [
    "SCALIA_DB_URL",
    "BETTER_AUTH_SECRET",
    "BETTER_AUTH_URL",
    "SCALIA_AGENT_CA_CERT",
    "SCALIA_AGENT_CA_KEY",
    "SCALIA_KEK_FILE",
  ])
    expect(causes).toContain(`${name} is not set`);
  for (const refusal of read.refusals) expect(refusal.fix.length).toBeGreaterThan(0);
});

test("complete settings start with loopback on 8080 and the defaults", () => {
  const read = readStartupConfig(complete);
  expect(read.ok).toBe(true);
  if (!read.ok) return;
  expect(read.value.host).toBe("127.0.0.1");
  expect(read.value.port).toBe(8080);
  expect(read.value.panelVersion).toBe("0.0.0");
  expect(read.value.webDist).toBeUndefined();
});

test("a port that is not a number from 1 to 65535 is refused", () => {
  for (const SCALIA_API_PORT of ["abc", "0", "70000", "80.5"]) {
    const read = readStartupConfig({ ...complete, SCALIA_API_PORT });
    expect(read.ok).toBe(false);
  }
});

test("the entrypoint refuses to start without its required settings, with the cause and the fix on stderr", async () => {
  const child = Bun.spawn([process.execPath, "src/index.ts"], {
    cwd: API_ROOT,
    env: { PATH: process.env.PATH ?? "" },
    stdout: "pipe",
    stderr: "pipe",
  });
  const [code, stderr] = await Promise.all([child.exited, new Response(child.stderr).text()]);
  expect(code).toBe(1);
  expect(stderr).toContain("refusing to start: SCALIA_DB_URL is not set");
  expect(stderr).toContain("fix: Set SCALIA_DB_URL");
  expect(stderr).not.toContain("BETTER_AUTH_SECRET=");
});

test("a missing agent CA file is refused by the preflight with the fixed cause; the path stays out of the refusal", async () => {
  const read = readStartupConfig({
    SCALIA_DB_URL: "postgres://panel:unused@127.0.0.1:5432/scalia_test",
    BETTER_AUTH_SECRET: "x".repeat(40),
    BETTER_AUTH_URL: "https://panel.example.com",
    SCALIA_AGENT_CA_CERT: "/nonexistent-scalia/ca.pem",
    SCALIA_AGENT_CA_KEY: "/nonexistent-scalia/ca-key.pem",
    SCALIA_KEK_FILE: "/nonexistent-scalia/kek",
  });
  if (!read.ok) throw new Error("the settings should load");
  // The database layer reads its URL from the environment when it is built; the CA check refuses before any query runs.
  const previous = process.env.SCALIA_DB_URL;
  process.env.SCALIA_DB_URL = "postgres://panel:unused@127.0.0.1:5432/scalia_test";
  let refusal: unknown;
  try {
    refusal = await Effect.runPromise(
      Effect.flip(
        preflight(read.value, {}).pipe(
          Effect.provide(Layer.mergeAll(BunServices.layer, PanelDbLive)),
        ),
      ),
    );
  } finally {
    if (previous === undefined) delete process.env.SCALIA_DB_URL;
    else process.env.SCALIA_DB_URL = previous;
  }
  expect(refusal).toEqual(AGENT_CA_REFUSAL);
  expect(JSON.stringify(refusal)).not.toContain("nonexistent-scalia");
});
