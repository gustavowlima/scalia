// T053, SC-006: axe on every route, in dark and light, against WCAG 2.2 AA. A critical violation fails the route.
// The full list of violations per route is attached to the report, so a serious one is seen even when it passes.

import { appendFileSync } from "node:fs";
import path from "node:path";
import AxeBuilder from "@axe-core/playwright";
import { expect, test } from "@playwright/test";
import { SCREENS } from "./support/stack";

const SUMMARY = path.join(SCREENS, "axe-summary.txt");

import { fixture, signIn } from "./support/session";

const routes = (slug: string): ReadonlyArray<{ name: string; path: string }> => [
  { name: "projects", path: "/projects" },
  { name: "new project", path: "/projects/new" },
  { name: "project", path: `/p/${slug}` },
  { name: "environment", path: `/p/${slug}/e/production` },
  { name: "service", path: `/p/${slug}/e/production/s/web` },
  { name: "releases", path: `/p/${slug}/e/production/s/web/releases` },
  { name: "logs", path: `/p/${slug}/e/production/s/web/logs` },
  { name: "metrics", path: `/p/${slug}/e/production/s/web/metrics` },
  { name: "domains", path: `/p/${slug}/e/production/s/web/domains` },
  { name: "secrets", path: `/p/${slug}/secrets` },
  { name: "servers", path: "/servers" },
  { name: "activity", path: "/activity" },
  { name: "settings", path: "/settings" },
  { name: "settings storage", path: "/settings/storage" },
  { name: "settings members", path: "/settings/members" },
  { name: "settings tokens", path: "/settings/tokens" },
  { name: "account security", path: "/account/security" },
];

for (const scheme of ["dark", "light"] as const) {
  test.describe(`${scheme} theme`, () => {
    test.use({ colorScheme: scheme });
    for (const route of routes(fixture().projectSlug)) {
      test(`${route.name} has no critical WCAG 2.2 AA violation @002-web @SC-006`, async ({
        page,
      }, testInfo) => {
        await signIn(page);
        await page.goto(route.path);
        await expect(page.locator("main")).toBeVisible();
        const results = await new AxeBuilder({ page })
          .withTags(["wcag2a", "wcag2aa", "wcag21aa", "wcag22aa"])
          .analyze();
        await testInfo.attach(`axe-${scheme}-${route.name.replace(/\s+/gu, "-")}.json`, {
          body: JSON.stringify(
            results.violations.map((v) => ({ id: v.id, impact: v.impact, nodes: v.nodes.length })),
            null,
            2,
          ),
          contentType: "application/json",
        });
        // Every impact is counted for the record; only critical fails the route (SC-006).
        const found = results.violations
          .map((v) => `${v.id}/${v.impact}/${v.nodes.length}`)
          .join(" ");
        appendFileSync(SUMMARY, `${scheme} ${route.name}: ${found || "none"}\n`);
        await page.screenshot({
          path: path.join(SCREENS, `e2e-${scheme}-${route.name.replace(/\s+/gu, "-")}.png`),
          fullPage: true,
        });
        const critical = results.violations.filter((v) => v.impact === "critical");
        expect(critical.map((v) => v.id)).toEqual([]);
      });
    }
  });
}
