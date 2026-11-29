import { afterEach, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { cleanup, render, screen } from "@testing-library/react";
import { Dialog, DialogContent } from "@/components/ui/dialog";

afterEach(cleanup);

// E2E-8 / @002-web: the panel CSP is style-src 'self', so a scroll lock whose CSS arrives as an injected <style>
// element is refused. The lock must come from the stylesheet, and the page must not depend on injected styles.
test("an open dialog locks page scroll through the stylesheet rule @002-web @FR-006", () => {
  render(
    <Dialog open>
      <DialogContent title="Confirm">
        <p>body</p>
      </DialogContent>
    </Dialog>,
  );
  expect(screen.getByRole("dialog", { name: "Confirm" })).toBeTruthy();
  expect(document.body.getAttribute("data-scroll-locked")).not.toBeNull();

  const css = readFileSync(new URL("../src/styles/app.css", import.meta.url), "utf8");
  expect(css).toMatch(/body\[data-scroll-locked\]\s*\{[^}]*overflow:\s*hidden/);
});

test("the built page carries no inline script or style that the CSP would refuse @002-web @FR-006", () => {
  const html = readFileSync(new URL("../index.html", import.meta.url), "utf8");
  expect(html).not.toMatch(/<style[\s>]/i);
  expect(html).not.toMatch(/<script(?![^>]*\bsrc=)[^>]*>/i);
  expect(html).not.toMatch(/\sstyle=/i);
});
