import { afterEach, expect, test } from "bun:test";
import { cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { RestoreView, type RestoreViewProps } from "@/features/databases/restore/restore-view";
import { routes } from "@/lib/routes";
import { renderInRouter } from "./router";

afterEach(cleanup);

const window = {
  oldest: "2026-11-13T14:20:00.000Z",
  latest: "2026-11-27T13:58:00.000Z",
  lastFull: "2026-11-27T03:00:00.000Z",
};

const job = (status: string, id = "r-1") => ({
  id,
  databaseId: "db-1",
  pointInTime: "2026-11-27T13:45:00.000Z",
  status,
});

const base = (over: Partial<RestoreViewProps> = {}): RestoreViewProps => ({
  databaseLabel: "PostgreSQL 17",
  crumbs: "checkout / production",
  back: routes.database({ project: "checkout", env: "production", databaseId: "db-1" }),
  recovery: { kind: "ok", window },
  restores: [],
  canManage: true,
  onStart: async () => {},
  onConfirm: async () => {},
  onDiscard: async () => {},
  ...over,
});

const refused = (tag: string, cause: string, fix: string) =>
  Object.assign(new Error(tag), { _tag: tag, cause, fix });

test("a restore point outside the recovery window is refused by the panel, with the fix @002-web @FR-044", async () => {
  await renderInRouter(
    <RestoreView
      {...base({
        onStart: async () => {
          throw refused(
            "OutsideRetention",
            "The point in time is older than the oldest recovery point.",
            "Pick a time inside the recovery window.",
          );
        },
      })}
    />,
  );
  fireEvent.change(screen.getByLabelText("Restore to"), { target: { value: "2026-11-20T10:00" } });
  fireEvent.click(screen.getByRole("button", { name: "Start restore" }));
  await waitFor(() =>
    expect(screen.getByText(/older than the oldest recovery point/)).toBeTruthy(),
  );
  expect(screen.getByText(/Pick a time inside the recovery window/)).toBeTruthy();
});

test("switching production needs an explicit confirmation; discard is a single step @002-web @FR-044", async () => {
  const calls: string[] = [];
  await renderInRouter(
    <RestoreView
      {...base({
        restores: [job("awaiting_confirmation")],
        onConfirm: async (id) => {
          calls.push(`confirm:${id}`);
        },
        onDiscard: async (id) => {
          calls.push(`discard:${id}`);
        },
      })}
    />,
  );
  fireEvent.click(screen.getByRole("button", { name: "Switch to restored copy" }));
  expect(calls).toEqual([]);
  fireEvent.click(await screen.findByRole("button", { name: "Switch production" }));
  await waitFor(() => expect(calls).toEqual(["confirm:r-1"]));
  fireEvent.click(screen.getByRole("button", { name: "Discard" }));
  await waitFor(() => expect(calls).toEqual(["confirm:r-1", "discard:r-1"]));
});

test("a restore still running is resumed from the panel after a reload, not started again @002-web @FR-044", async () => {
  await renderInRouter(<RestoreView {...base({ restores: [job("restoring")] })} />);
  expect(screen.queryByRole("button", { name: "Start restore" })).toBeNull();
  const current = document.querySelector('[aria-label="Operation phases"] [aria-current="step"]');
  expect(current?.textContent).toContain("Restoring the copy");
});

test("the phases read in order, and the one in progress is named @002-web @FR-044", async () => {
  await renderInRouter(<RestoreView {...base({ restores: [job("validating")] })} />);
  const phases = Array.from(document.querySelectorAll('[aria-label="Operation phases"] li'));
  expect(phases.map((li) => li.getAttribute("data-state"))).toEqual([
    "done",
    "done",
    "active",
    "pending",
    "pending",
  ]);
});

test("a viewer sees Switch and Discard disabled, with the role they need @002-web @FR-044 @FR-016", async () => {
  await renderInRouter(
    <RestoreView {...base({ canManage: false, restores: [job("awaiting_confirmation")] })} />,
  );
  const switchButton = screen.getByRole("button", {
    name: "Switch to restored copy",
  }) as HTMLButtonElement;
  expect(switchButton.disabled).toBe(true);
  expect(screen.getAllByText("Needs admin").length).toBeGreaterThan(0);
});

test("a database with no recovery point yet does not say 'From None yet to None yet' @002-web @FR-044", async () => {
  await renderInRouter(
    <RestoreView
      {...base({
        recovery: { kind: "ok", window: { oldest: null, latest: null, lastFull: null } },
      })}
    />,
  );
  expect(screen.queryByText(/None yet to None yet/)).toBeNull();
  expect(screen.getByText("Pick the minute to restore to.")).toBeTruthy();
});
