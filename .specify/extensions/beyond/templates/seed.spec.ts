import { test } from "@playwright/test";

// Seed for generated e2e tests: shared setup (login, fixtures, base URL) lives here.
// Agents run it before planning and copy its setup into every generated test.
test("seed", async ({ page }) => {
  await page.goto("/");
});
