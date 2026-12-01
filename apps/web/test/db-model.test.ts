import { expect, test } from "bun:test";
import { formatPoint } from "@/features/databases/db-model";

test("a recovery point is shown on a 24 hour clock, and none is 'None yet' @002-web @FR-044", () => {
  expect(formatPoint(null)).toBe("None yet");
  expect(formatPoint("2026-11-27T15:05:00.000Z")).not.toMatch(/AM|PM/i);
});
