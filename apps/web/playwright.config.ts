import { defineConfig, devices } from "@playwright/test";
import { API_ROOT, BASE_URL, STACK_ENV, WEB_ROOT } from "./test/e2e/support/stack";

// The e2e stack: the built web app served by the panel (the same origin, as in production), on scalia_test only.
// The replica driver is simulated in the harness (test/support/e2e-panel.ts); no real VM is reached.
export default defineConfig({
  testDir: "./test/e2e",
  globalSetup: "./test/e2e/support/global-setup.ts",
  testIgnore: ["**/support/**"],
  // Playwright clears this folder on every run, so the run output stays out of the repository.
  outputDir: "/tmp/scalia-e2e/test-results",
  use: { baseURL: BASE_URL, trace: "retain-on-failure", screenshot: "only-on-failure" },
  // The captures (T054) seed data and load the panel; they run after the timed scenarios, so they cannot slow them.
  projects: [
    {
      name: "desktop",
      testIgnore: ["**/support/**", "**/captures.spec.ts"],
      use: { ...devices["Desktop Chrome"], viewport: { width: 1200, height: 800 } },
    },
    {
      name: "captures",
      testMatch: "**/captures.spec.ts",
      dependencies: ["desktop"],
      use: { ...devices["Desktop Chrome"], viewport: { width: 1200, height: 800 } },
    },
  ],
  webServer: {
    command: `bun run build && cd ${API_ROOT} && bun test/support/e2e-panel.ts`,
    cwd: WEB_ROOT,
    url: `${BASE_URL}/health`,
    reuseExistingServer: false,
    env: STACK_ENV,
    timeout: 180_000,
  },
});
