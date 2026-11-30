import { afterEach, expect, test } from "bun:test";
import { cleanup, render, screen } from "@testing-library/react";
import {
  type ActivityFilters,
  ANY,
  auditPageFilters,
  groupByDay,
  hiddenByFilters,
  trailStats,
} from "@/features/activity/activity-filters";
import { ActivityList } from "@/features/activity/activity-list";
import { ActivityStats } from "@/features/activity/activity-screen";

afterEach(cleanup);

const NOW = Date.UTC(2026, 10, 27, 15, 0, 0);
const DAY = 24 * 60 * 60 * 1000;

type Event = {
  id: string;
  actor: string;
  action: string;
  target: string;
  result: string;
  outcome: string;
  at: string;
};

const event = (id: string, over: Partial<Event> = {}): Event => ({
  id,
  actor: "user:ana",
  action: "deploy.start",
  target: "service:checkout-api",
  result: "success",
  outcome: "success",
  at: new Date(NOW - 60_000).toISOString(),
  ...over,
});

const all: ActivityFilters = {
  person: ANY,
  resource: ANY,
  result: ANY,
  action: ANY,
  period: "all",
};

test("the result choice becomes the outcome filter sent to the panel, and any is not sent @002-web @FR-032", () => {
  expect(auditPageFilters({ ...all, result: "denied" }, NOW)).toEqual({ outcome: "denied" });
  expect(auditPageFilters(all, NOW)).toEqual({});
});

test("the person, resource and action choices are sent as they are @002-web @FR-032", () => {
  expect(
    auditPageFilters(
      { ...all, person: "user:bruno", resource: "service:billing", action: "deploy.start" },
      NOW,
    ),
  ).toEqual({ person: "user:bruno", resource: "service:billing", action: "deploy.start" });
});

test("Last 7 days is sent as a from time 7 days back, and All time sends none @002-web @FR-032", () => {
  expect(auditPageFilters({ ...all, period: "7d" }, NOW).from).toBe(
    new Date(NOW - 7 * DAY).toISOString(),
  );
  expect(auditPageFilters({ ...all, period: "30d" }, NOW).from).toBe(
    new Date(NOW - 30 * DAY).toISOString(),
  );
  expect(auditPageFilters({ ...all, period: "all" }, NOW).from).toBeUndefined();
});

test("events are grouped under Today and Yesterday, newest first @002-web @FR-032", () => {
  const events = [
    event("yesterday", { at: new Date(NOW - DAY).toISOString() }),
    event("today-late", { at: new Date(NOW - 1000).toISOString() }),
    event("today-early", { at: new Date(NOW - 3600_000).toISOString() }),
  ];
  const groups = groupByDay(events, NOW);
  expect(groups.map((g) => g.label)).toEqual(["Today", "Yesterday"]);
  expect(groups[0]?.events.map((e) => e.id)).toEqual(["today-late", "today-early"]);
});

test("a denied action is marked denied in the list @002-web @FR-032", () => {
  render(
    <ActivityList
      groups={groupByDay(
        [event("b", { outcome: "denied", result: "denied", action: "secret.reveal" })],
        NOW,
      )}
    />,
  );
  expect(screen.getByText("Today")).toBeTruthy();
  expect(screen.getByText("secret.reveal")).toBeTruthy();
  expect(screen.getByText("denied")).toBeTruthy();
});

// Bug activity-empty-says-filtered: the default period is sent as a filter, so an organization with no event at all
// read "Nothing matches these filters". The empty trail is told apart from a filter that hides every event.
test("S20 an empty trail is not reported as filtered, even with the default period sent @002-web @SC-002", () => {
  const request = auditPageFilters(
    { person: ANY, resource: ANY, result: ANY, action: ANY, period: "7d" },
    NOW,
  );
  expect(hiddenByFilters(request, 0)).toBe(false);
  expect(hiddenByFilters(request, 3)).toBe(true);
  expect(hiddenByFilters({}, 3)).toBe(false);
});

test("the stat tiles count the period's events, deploys, denials and secret reveals @002-web @FR-032", () => {
  const events = [
    event("1"),
    event("2", { action: "deploy.rollback" }),
    event("3", { action: "deploy.start", outcome: "denied" }),
    event("4", { action: "secret.reveal" }),
    event("5", { action: "domain.add" }),
    event("old", { at: new Date(NOW - 10 * DAY).toISOString() }),
  ];
  const from = new Date(NOW - 7 * DAY).toISOString();
  expect(trailStats(events, from)).toEqual({ events: 5, deploys: 2, denied: 1, reveals: 1 });
  expect(trailStats(events, undefined).events).toBe(6);
  render(<ActivityStats stats={trailStats(events, from)} />);
  for (const label of ["Events", "Deploys", "Denied", "Secret reveals"]) {
    expect(screen.getByText(label)).toBeTruthy();
  }
  expect(screen.getByText("5")).toBeTruthy();
});

test("the stat tiles wait for the whole trail instead of showing a partial count @002-web @FR-032", () => {
  render(<ActivityStats stats={undefined} />);
  expect(screen.getAllByText("…").length).toBe(4);
});
