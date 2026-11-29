import { afterEach, expect, test } from "bun:test";
import { applyTheme, savedTheme } from "@/lib/theme";

afterEach(() => applyTheme("system"));

test("theme follows the OS until one is chosen, and the choice sticks @002-web @FR-018", () => {
  const root = document.documentElement;
  expect(root.hasAttribute("data-theme")).toBe(false);
  expect(savedTheme()).toBe("system");

  applyTheme("light");
  expect(root.getAttribute("data-theme")).toBe("light");
  expect(savedTheme()).toBe("light");

  applyTheme("system");
  expect(root.hasAttribute("data-theme")).toBe(false);
  expect(savedTheme()).toBe("system");
});
