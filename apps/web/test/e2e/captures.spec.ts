// T054: captures of the screens a11y.spec.ts does not reach (S01, S02, S13, S14, Dashboard, New project steps 2 and 3,
// the drawers, the failed deploy, New service, the project Deploy) and of S12, S15, S16 and S18 with data. S15 and S16 use the
// server the seed writes (no agent runs in e2e), in dark and light, for the comparison with their
// Doop frames (specs/002-web/fidelity.md). Data is made through the real panel, as deploy.spec.ts does: the screens
// first, and the panel's /rpc only for what no screen makes yet (an organization secret).
import path from "node:path";
import { expect, type Page, test } from "@playwright/test";
import { rpc } from "./support/rpc";
import { fixture, signIn } from "./support/session";
import { BASE_URL, SCREENS } from "./support/stack";

const digest = (c: string) => `sha256:${c.repeat(64)}`;
// The e2e panel fails the health check of this digest (apps/api/test/support/e2e-panel.ts).
const FAILING = digest("f");

const settle = async (page: Page) => {
  await page.waitForLoadState("networkidle");
  // No "Loading…" text left on the screen (S18 dark was captured while it loaded).
  await expect(page.getByText(/^Loading/)).toHaveCount(0, { timeout: 15_000 });
};

for (const scheme of ["dark", "light"] as const) {
  test.describe(`${scheme} captures`, () => {
    test.use({ colorScheme: scheme });
    test.describe.configure({ mode: "serial" });
    const shot = async (page: Page, name: string) => {
      await settle(page);
      await page.screenshot({
        path: path.join(SCREENS, `e2e-${scheme}-${name}.png`),
        fullPage: true,
      });
    };
    const account = fixture();
    const project = `/p/${account.projectSlug}`;
    const env = `${project}/e/${account.envName}`;
    const service = `cap-${scheme}`;

    test(`S01 sign in and second factor @002-web @SC-007`, async ({ page }) => {
      await page.goto("/login");
      await expect(page.getByLabel("Email")).toBeVisible();
      await shot(page, "login");
      await page.getByLabel("Email").fill(account.email);
      await page.getByLabel("Password").fill(account.password);
      await page.getByRole("button", { name: /^sign in$/i }).click();
      await expect(page).toHaveURL(/\/login\/2fa/);
      await shot(page, "login-2fa");
    });

    test(`S02 device and Dashboard @002-web @SC-007`, async ({ page }) => {
      await signIn(page, account);
      await page.goto("/device");
      await expect(page.getByRole("heading").first()).toBeVisible();
      await shot(page, "device");
      await page.goto("/");
      await expect(page.locator("main")).toBeVisible();
      await shot(page, "dashboard");
    });

    test(`New project steps 2 and 3 @002-web @SC-007`, async ({ page }) => {
      test.setTimeout(90_000);
      await signIn(page, account);
      await page.goto("/projects/new");
      await page.getByLabel("Image").fill(`registry.local/capture@${digest("b")}`);
      await page.getByRole("button", { name: "Continue" }).click();
      await expect(page.getByLabel("Project name")).toBeVisible();
      await page
        .getByLabel("Project name")
        .fill(`Capture ${scheme} ${crypto.randomUUID().slice(0, 4)}`);
      await page.getByLabel("Health check path").fill("/healthz");
      await shot(page, "new-project-configure");
      await page.getByRole("button", { name: "Deploy" }).click();
      await expect(page.getByRole("heading", { name: /is live$/ })).toBeVisible({
        timeout: 60_000,
      });
      await shot(page, "new-project-deploy");
    });

    test(`S06 New service, then a deploy, a failed deploy and the drawers @002-web @SC-007`, async ({
      page,
    }) => {
      test.setTimeout(120_000);
      await signIn(page, account);
      await page.goto(env);
      await page.getByRole("link", { name: "New service" }).first().click();
      await expect(page.getByRole("heading", { name: "New service" })).toBeVisible();
      await page.getByLabel("Name").fill(service);
      await page.getByLabel("Health check").fill("/healthz");
      await shot(page, "new-service");
      await page.getByRole("button", { name: "Create service" }).click();
      await expect(page.getByRole("heading", { name: service })).toBeVisible();

      const deploy = async (image: string) => {
        await page.getByRole("button", { name: "Deploy image" }).first().click();
        const form = page.getByRole("form", { name: "Deploy image" });
        await form.getByLabel("Image").fill(image);
        return form;
      };
      const form = await deploy(`registry.local/${service}@${digest("c")}`);
      await shot(page, "deploy-drawer");
      await form.getByRole("button", { name: "Deploy image" }).click();
      await expect(page.getByText("Live", { exact: true }).first()).toBeVisible({
        timeout: 60_000,
      });

      await (await deploy(`registry.local/${service}@${FAILING}`))
        .getByRole("button", { name: "Deploy image" })
        .click();
      await expect(page.getByRole("dialog")).toBeHidden({ timeout: 60_000 });
      await expect(page.getByText(/^Last log lines of release/)).toBeVisible({ timeout: 60_000 });
      await shot(page, "deploy-failed");

      await page.getByRole("button", { name: "Edit settings" }).click();
      await expect(page.getByRole("dialog")).toBeVisible();
      await shot(page, "service-drawer");
      await page.keyboard.press("Escape");

      await page.getByRole("link", { name: "Releases" }).click();
      await expect(page.getByText("Release 2", { exact: true })).toBeVisible();
      await shot(page, "releases-with-data");
    });

    test(`S05 project Deploy @002-web @SC-007`, async ({ page }) => {
      await signIn(page, account);
      await page.goto(project);
      await page.getByRole("button", { name: "Deploy", exact: true }).click();
      await expect(page.getByRole("dialog")).toBeVisible();
      await shot(page, "project-deploy");
    });

    test(`S12 storage, S13 database, its drawer and S14 restore @002-web @SC-007`, async ({
      page,
    }) => {
      test.setTimeout(90_000);
      await signIn(page, account);
      const secret = `BACKUP_S3_${scheme.toUpperCase()}`;
      await rpc(page, "secret.set", {
        scopeType: "org",
        scopeId: account.orgId,
        name: secret,
        value: JSON.stringify({ accessKeyId: "e2e", secretAccessKey: "e2e-secret" }),
        idempotencyKey: crypto.randomUUID(),
      });
      await page.goto("/settings/storage");
      await page.getByRole("button", { name: "Add bucket" }).first().click();
      await page.getByLabel("Name", { exact: true }).fill(`backups-${scheme}`);
      await page.getByLabel("Endpoint", { exact: true }).fill("https://s3.sa-east-1.amazonaws.com");
      await page.getByLabel("Bucket", { exact: true }).fill(`scalia-${scheme}`);
      await page.getByLabel("Region", { exact: true }).fill("sa-east-1");
      // The panel wants the prefix as org/project/env/resource (see .specify/bugs/storage-refusal-hidden).
      await page.getByLabel("Path in the bucket").fill(`acme/demo/${scheme}/backups`);
      await page.getByLabel("Credential secret").fill(secret);
      await page.getByRole("button", { name: "Connect bucket" }).click();
      await expect(page.getByText(`backups-${scheme}`).first()).toBeVisible({ timeout: 15_000 });
      await shot(page, "settings-storage");

      await page.goto(env);
      await page.getByRole("tab", { name: "Databases" }).click();
      await page.getByRole("button", { name: "New database" }).click();
      const dialog = page.getByRole("dialog");
      const name = dialog.getByLabel("Name");
      if ((await name.count()) > 0) await name.fill(`db-${scheme}`);
      await dialog.getByRole("combobox", { name: "Backup storage" }).click();
      await page.getByRole("option", { name: new RegExp(`backups-${scheme}`) }).click();
      await dialog.getByRole("button", { name: "Create database" }).click();
      await expect(dialog).toBeHidden({ timeout: 15_000 });
      await page.getByRole("tab", { name: "Databases" }).click();
      await page
        .getByRole("link")
        .filter({ hasText: /db|postgres/i })
        .first()
        .click();
      await expect(page).toHaveURL(/\/databases\//);
      await expect(page.getByRole("button", { name: "Configure" })).toBeVisible({
        timeout: 15_000,
      });
      await shot(page, "database");
      await page.getByRole("button", { name: "Configure" }).click();
      await expect(page.getByRole("dialog")).toBeVisible();
      await shot(page, "database-drawer");
      await page.keyboard.press("Escape");
      await page.goto(`${page.url().replace(/\/$/, "")}/restore`);
      await expect(page.locator("main")).toBeVisible();
      await shot(page, "restore");
    });

    test(`S15 servers with a server and S16 its detail @002-web @SC-007`, async ({ page }) => {
      await signIn(page, account);
      await page.goto("/servers");
      await expect(page.getByText("worker-1")).toBeVisible();
      await shot(page, "servers-list");
      await page.goto(`/servers/${account.vmId}`);
      await expect(page.getByRole("heading", { name: /worker-1/ })).toBeVisible();
      await shot(page, "server-detail");
    });

    test(`S15 servers and S18 tokens with data @002-web @SC-007`, async ({ page }) => {
      await signIn(page, account);
      await page.goto("/servers");
      await page.getByRole("button", { name: "Add server" }).first().click();
      const dialog = page.getByRole("dialog");
      const nameField = dialog.getByLabel("Name");
      if ((await nameField.count()) > 0) await nameField.fill(`worker-${scheme}`);
      await dialog.getByRole("checkbox", { name: "worker" }).click();
      await dialog.getByRole("button", { name: "Create token" }).click();
      await expect(dialog.getByRole("button", { name: "Done" })).toBeVisible();
      await shot(page, "servers-token");
      await dialog.getByRole("button", { name: "Done" }).click();
      await shot(page, "servers");
      await page.goto("/settings/tokens");
      await settle(page);
      await page.getByRole("button", { name: "New token" }).first().click();
      const tokenDialog = page.getByRole("dialog");
      await tokenDialog.getByLabel("Name").fill(`ci-${scheme}`);
      const expires = new Date(Date.now() + 30 * 86_400_000).toISOString().slice(0, 10);
      await tokenDialog.getByLabel("Expires on").fill(expires);
      await tokenDialog.getByRole("button", { name: "Create token" }).click();
      await expect(page.getByText(`ci-${scheme}`).first()).toBeVisible({ timeout: 15_000 });
      await shot(page, "settings-tokens-created");
      await page.goto("/settings/tokens");
      await expect(page.getByText(`ci-${scheme}`).first()).toBeVisible();
      await shot(page, "settings-tokens");
    });

    // The states the frames draw and the captures above do not reach: a CLI code, a refused second factor, field errors,
    // the last owner, a bucket test, the Environments tab and Activity with events (second review, 2026-12-01).
    test(`states the frames draw @002-web @SC-007`, async ({ page }) => {
      test.setTimeout(120_000);
      await page.goto("/login");
      await page.getByLabel("Email").fill(account.email);
      await page.getByLabel("Password").fill(account.password);
      await page.getByRole("button", { name: /^sign in$/i }).click();
      await expect(page).toHaveURL(/\/login\/2fa/);
      await page.getByLabel(/code/i).first().fill("000000");
      await page
        .getByRole("button", { name: /verify|continue|sign in/i })
        .first()
        .click();
      await expect(page.getByText(/not accepted/)).toBeVisible();
      await shot(page, "login-2fa-error");

      await signIn(page, account);
      // A real device code, as the CLI asks for it.
      const code = (await (
        await page.request.post("/api/auth/device/code", {
          headers: { origin: BASE_URL },
          data: { client_id: "scalia-cli", device_name: `capture-${scheme}` },
        })
      ).json()) as { user_code: string };
      await page.goto(`/device?user_code=${code.user_code}`);
      await expect(page.getByRole("button", { name: /approve/i })).toBeVisible();
      await shot(page, "device-code");

      await page.goto(`${env}/new-service`);
      await page.getByLabel("Port").fill("70000");
      await page.getByLabel("Replicas").fill("0");
      await page.getByLabel("Name").fill(`bad-${scheme}`);
      await page.getByLabel("Replicas").blur();
      await expect(page.getByText(/65535/).first()).toBeVisible();
      await shot(page, "new-service-errors");

      await page.goto(project);
      await page.getByRole("link", { name: "Environments" }).click();
      await shot(page, "project-environments");

      await page.goto("/settings/members");
      await page.getByRole("button", { name: "Remove" }).first().click();
      await page.getByRole("dialog").getByRole("button", { name: "Remove member" }).click();
      await shot(page, "settings-members-last-owner");

      await page.goto("/settings/storage");
      await page.getByRole("button", { name: "Test" }).first().click();
      await expect(page.getByText(/tested|failed|could not/i).first()).toBeVisible({
        timeout: 30_000,
      });
      await shot(page, "settings-storage-test");

      // The audit drain writes in batches: reload until the first events are in.
      await expect(async () => {
        await page.goto("/activity");
        await expect(page.getByText("No activity yet")).toHaveCount(0, { timeout: 2_000 });
      }).toPass({ timeout: 60_000 });
      await shot(page, "activity-data");
    });
  });
}
