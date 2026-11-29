import { expect, test } from "bun:test";
import { join } from "node:path";

// The entrypoint runs its telemetry check before the schema check, so a bad telemetry setting is refused without a database.
const API_ROOT = join(import.meta.dir, "..");

const required = {
  SCALIA_DB_URL: "postgres://panel:unused@127.0.0.1:5432/scalia_test",
  BETTER_AUTH_SECRET: "x".repeat(40),
  BETTER_AUTH_URL: "https://panel.example.com",
  SCALIA_AGENT_CA_CERT: "/run/secrets/agent-ca.pem",
  SCALIA_AGENT_CA_KEY: "/run/secrets/agent-ca-key.pem",
  SCALIA_KEK_FILE: "/run/secrets/kek",
};

const start = async (env: Record<string, string>) => {
  const child = Bun.spawn([process.execPath, "src/index.ts"], {
    cwd: API_ROOT,
    env: { PATH: process.env.PATH ?? "", ...required, ...env },
    stdout: "pipe",
    stderr: "pipe",
  });
  const [code, stderr] = await Promise.all([child.exited, new Response(child.stderr).text()]);
  return { code, stderr };
};

test("an OTLP endpoint that is not https is refused at start, with the cause and the fix", async () => {
  const { code, stderr } = await start({
    SCALIA_OTLP_LOGS_ENDPOINT: "http://victorialogs.example.com:9428",
  });
  expect(code).toBe(1);
  expect(stderr).toContain("refusing to start: SCALIA_OTLP_LOGS_ENDPOINT uses http:");
  expect(stderr).toContain("fix: Use an https:// endpoint");
});

test("an OTLP endpoint with no token file is refused at start, naming the variable", async () => {
  const { code, stderr } = await start({
    SCALIA_OTLP_LOGS_ENDPOINT: "https://victorialogs.example.com:9428",
    SCALIA_ENVIRONMENT: "dev",
    SCALIA_OTLP_TOKEN_FILE: "/run/secrets/no-such-token",
  });
  expect(code).toBe(1);
  expect(stderr).toContain("SCALIA_OTLP_TOKEN_FILE points to /run/secrets/no-such-token");
});
