// T024, SC-001 and SC-003: sign in, open the service, deploy an image by digest, and reach "done".
// After the flow, nothing secret sits in storage, and no visited URL carries a token or a secret.
import path from "node:path";
import { expect, test } from "@playwright/test";
import { browserStateLeaks, fixture, signIn } from "./support/session";
import { SCREENS } from "./support/stack";

test("sign in, deploy by digest, reach done @002-web @SC-001 @SC-003", async ({ page }) => {
  test.setTimeout(120_000);
  const account = fixture();
  const visited: string[] = [];
  page.on("framenavigated", (frame) => {
    if (frame === page.mainFrame()) visited.push(frame.url());
  });

  await signIn(page, account);
  // The service route takes the service name; the seed names it "web".
  await page.goto(`/p/${account.projectSlug}/e/${account.envName}/s/web`);
  await expect(page.getByRole("heading", { name: "web" })).toBeVisible();
  await page.screenshot({ path: path.join(SCREENS, "e2e-deploy-01-service.png"), fullPage: true });

  await page.getByRole("button", { name: "Deploy image" }).first().click();
  const form = page.getByRole("form", { name: "Deploy image" });
  await expect(form).toBeVisible();

  // A tag is refused on the field (ImageNotDigest), with the cause and the fix next to it.
  await form.getByLabel("Image").fill("registry.local/web:latest");
  await form.getByRole("button", { name: "Deploy image" }).click();
  await expect(form.getByText(/is a tag, not a digest/)).toBeVisible();

  // Since spec 003 a release records its repository, so the reference is repository@digest (bug deploy-digest-without-repository).
  await form.getByLabel("Image").fill(`registry.local/web@sha256:${"a".repeat(64)}`);
  await form.getByRole("button", { name: "Deploy image" }).click();

  // The operation ends in "done" (phase label "Done"), and the release it made shows as "Live" with the release number.
  await expect(page.getByText("Live", { exact: true }).first()).toBeVisible({ timeout: 60_000 });
  await expect(page.getByText("Release 1", { exact: true }).first()).toBeVisible();
  await page.screenshot({ path: path.join(SCREENS, "e2e-deploy-02-done.png"), fullPage: true });

  // SC-003: no password, TOTP secret or token in storage. Cookies are HttpOnly, so script cannot read them.
  expect(await browserStateLeaks(page, [account.password, account.totpSecret])).toEqual([]);
  expect(visited.join("\n")).not.toMatch(/token|secret|password/i);
});
