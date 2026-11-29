import { afterEach, expect, test } from "bun:test";
import { cleanup, render, screen } from "@testing-library/react";
import { LiveLines } from "@/features/logs/live-lines";

// Bug logs-empty-with-lines: the "no lines" state follows the lines on screen (history and live), not the history alone.
afterEach(cleanup);

const props = {
  serviceId: "svc_1",
  since: "2026-11-29T21:00:00.000Z",
  search: "",
  onSeen: () => {},
  empty: <p>No log lines</p>,
};
const line = {
  at: "2026-11-29T21:30:00.000Z",
  line: "listening",
  releaseNumber: 1,
  replicaId: "rep_01",
};

test("S09 logs: with no line on screen the empty state shows inside the log area @002-web @SC-002", () => {
  render(<LiveLines {...props} history={[]} />);
  expect(screen.getByText("No log lines")).toBeTruthy();
});

test("S09 logs: once a line is on screen the empty state is gone @002-web @SC-002", () => {
  render(<LiveLines {...props} history={[line] as never} />);
  expect(screen.queryByText("No log lines")).toBeNull();
  expect(screen.getByText("listening")).toBeTruthy();
});
