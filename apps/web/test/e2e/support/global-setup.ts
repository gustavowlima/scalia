// Seeds the e2e account before the suite. The seed runs under Bun (it uses Bun-native file writes and the API's modules).
import { spawnSync } from "node:child_process";
import { API_ROOT, STACK_ENV } from "./stack";

export default function globalSetup(): void {
  const result = spawnSync("bun", ["test/support/e2e-seed.ts"], {
    cwd: API_ROOT,
    env: { ...process.env, ...STACK_ENV },
    encoding: "utf8",
  });
  if (result.status !== 0) {
    throw new Error(
      `the e2e seed failed with exit ${result.status}: ${result.stderr.slice(0, 500)}`,
    );
  }
}
