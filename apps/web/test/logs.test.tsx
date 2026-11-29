import { afterEach, expect, test } from "bun:test";
import { cleanup, render, screen } from "@testing-library/react";
import {
  admit,
  emptyBuffer,
  isTooFast,
  type LogEntry,
  MAX_LINES,
  RATE_LIMIT,
} from "@/features/logs/buffer";
import { LineList } from "@/features/logs/live-lines";

afterEach(cleanup);

const entry = (i: number, replicaId = "replica-01"): LogEntry => ({
  serviceId: "svc_1",
  releaseNumber: 41,
  replicaId,
  at: new Date(Date.UTC(2026, 10, 27, 14, 0, 0) + i).toISOString(),
  line: `line ${i}`,
});

test("the buffer keeps the newest lines and counts the ones it dropped @002-web @FR-023", () => {
  const incoming = Array.from({ length: MAX_LINES + 15 }, (_, i) => entry(i));
  const buf = admit(emptyBuffer, incoming, 0);
  expect(buf.lines.length).toBe(MAX_LINES);
  expect(buf.dropped).toBe(15);
  expect(buf.lines[0]?.line).toBe("line 15");
  expect(buf.lines.at(-1)?.line).toBe(`line ${MAX_LINES + 14}`);
});

test("a resumed stream that repeats the last line does not show it twice @002-web @FR-014", () => {
  const first = admit(emptyBuffer, [entry(1), entry(2)], 0);
  const resumed = admit(first, [entry(2), entry(3)], 10);
  expect(resumed.lines.map((l) => l.line)).toEqual(["line 1", "line 2", "line 3"]);
});

test("more than 1,000 lines in a second is reported as too fast @002-web @FR-023", () => {
  const burst = Array.from({ length: RATE_LIMIT + 1 }, (_, i) => entry(i));
  expect(isTooFast(admit(emptyBuffer, burst, 500))).toBe(true);
  expect(isTooFast(admit(emptyBuffer, burst.slice(0, 20), 500))).toBe(false);
});

test("the list renders only the rows in view, not every line @002-web @FR-023", () => {
  const lines = Array.from({ length: 2000 }, (_, i) => entry(i));
  render(<LineList lines={lines} />);
  const rows = screen.getByRole("log").firstElementChild?.children.length ?? 0;
  expect(rows).toBeGreaterThan(0);
  expect(rows).toBeLessThan(60);
  expect(screen.getByText("line 0")).toBeTruthy();
});

test("a time that does not parse shows a fixed placeholder, never the server's text @002-web @FR-023", () => {
  render(<LineList lines={[{ ...entry(1), at: "not-a-time" }]} />);
  expect(screen.getByText("--:--:--")).toBeTruthy();
  expect(document.body.textContent).not.toContain("not-a-time");
});
