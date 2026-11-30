import { afterEach, expect, test } from "bun:test";
import { cleanup, render, screen } from "@testing-library/react";
import { clockOf, LiveLines, ReconnectingNotice, replicaLabel } from "@/features/logs/live-lines";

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

// T052 S09 reconnecting: the notice LiveLines shows while the stream's onReconnecting holds it (the mechanism is in
// stream.test.ts). It names the last line received, the point the stream resumes from.
test("S09 logs reconnecting: the notice says the connection was lost and where it resumes @002-web @SC-002", () => {
  render(<ReconnectingNotice lastAt={line.at} />);
  const notice = screen.getByRole("status");
  expect(notice.textContent).toContain("Connection lost. Reconnecting and resuming");
  expect(notice.textContent).toContain(`from ${clockOf(line.at)}`);
  expect(notice.textContent).toContain("no lines will be skipped");
});

test("S09 logs reconnecting with no line yet: the notice does not name a time @002-web @SC-002", () => {
  render(<ReconnectingNotice lastAt={undefined} />);
  expect(screen.getByRole("status").textContent).toBe(
    "Connection lost. Reconnecting and resuming, no lines will be skipped.",
  );
});

test("a log row names the replica by the index at the end of its id, in two digits @002-web @FR-014", () => {
  expect(replicaLabel("rel_9f2c-1")).toBe("01");
  expect(replicaLabel("rep_12")).toBe("12");
  expect(replicaLabel("web-a")).toBe("-a");
});
