import { afterEach, expect, test } from "bun:test";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { ActivityEmpty } from "@/features/activity/activity-screen";
import { DeployStep } from "@/features/new-project/new-project-flow";

afterEach(cleanup);

// T052 (SC-002): states that had no test seam.
test("S20 activity with no event at all says the trail is empty @002-web @SC-002", () => {
  render(<ActivityEmpty filtered={false} canWiden onShowAll={() => {}} />);
  expect(screen.getByText("No activity yet")).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Show all time" })).toBeNull();
});

test("S20 activity with no result for the filters offers to widen the period @002-web @SC-002", () => {
  let widened = 0;
  render(
    <ActivityEmpty
      filtered
      canWiden
      onShowAll={() => {
        widened += 1;
      }}
    />,
  );
  expect(screen.getByText("Nothing matches these filters")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Show all time" }));
  expect(widened).toBe(1);
});

test("new project: a first release that failed its health check says nothing serves yet @002-web @SC-002 @FR-059", () => {
  render(<DeployStep slug="checkout" phase="rolled_back" />);
  expect(screen.getByText("checkout did not start")).toBeTruthy();
  expect(screen.getByText(/nothing serves yet/)).toBeTruthy();
});
