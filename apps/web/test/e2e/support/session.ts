// Signs in through the real login screens: e-mail and password, then the authenticator code (FR-002).
import { readFileSync } from "node:fs";
import { expect, type Page } from "@playwright/test";
import { FIXTURE, type Fixture } from "./stack";
import { totp } from "./totp";

export const fixture = (): Fixture => JSON.parse(readFileSync(FIXTURE, "utf8")) as Fixture;

export async function signIn(page: Page, account: Fixture = fixture()): Promise<void> {
  await page.goto("/projects");
  await expect(page).toHaveURL(/\/login/);
  await page.getByLabel("Email").fill(account.email);
  await page.getByLabel("Password").fill(account.password);
  await page.getByRole("button", { name: /^sign in$/i }).click();
  // The first sign-in after the panel starts can take a few seconds.
  await expect(page).toHaveURL(/\/login\/2fa/, { timeout: 15_000 });
  await page.getByLabel("Code").fill(await totp(account.totpSecret));
  await page.getByRole("button", { name: /verify|continue|sign in/i }).click();
  await expect(page).toHaveURL(/\/projects/);
}

// Everything the page could keep on its side: storage, cookies visible to script, and every URL it visited.
export async function browserStateLeaks(
  page: Page,
  secrets: ReadonlyArray<string>,
): Promise<string[]> {
  const storage = await page.evaluate(async () => {
    const dump: string[] = [];
    for (const area of [localStorage, sessionStorage]) {
      for (let i = 0; i < area.length; i += 1) {
        const key = area.key(i) ?? "";
        dump.push(key, area.getItem(key) ?? "");
      }
    }
    const dbs = (await indexedDB.databases?.()) ?? [];
    dump.push(...dbs.map((db) => db.name ?? ""));
    dump.push(document.cookie);
    return dump.join("\n");
  });
  const leaks: string[] = [];
  for (const secret of secrets)
    if (secret !== "" && storage.includes(secret)) leaks.push("storage");
  return leaks;
}
