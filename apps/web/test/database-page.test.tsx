import { afterEach, expect, test } from "bun:test";
import { cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import {
  DatabasePageView,
  type DatabasePageViewProps,
} from "@/features/databases/database-page-view";
import { routes } from "@/lib/routes";
import { renderInRouter } from "./router";

afterEach(cleanup);

const db = {
  id: "db-1",
  envId: "env-1",
  version: "17",
  sizeClass: "medium",
  storageId: "st-1",
  status: "ready",
  lastBackupAt: "2026-11-27T12:00:00.000Z",
  walLagS: 12,
};

const base = (over: Partial<DatabasePageViewProps> = {}): DatabasePageViewProps => ({
  crumbs: "checkout / production",
  db,
  preview: false,
  canManage: true,
  restore: routes.databaseRestore({ project: "checkout", env: "production", databaseId: "db-1" }),
  drawer: null,
  onConfigure: () => {},
  onDelete: async () => {},
  ...over,
});

test("the replication lag is read against the 5 min recovery target, and above it is flagged @002-web @FR-027", async () => {
  await renderInRouter(<DatabasePageView {...base({ db: { ...db, walLagS: 420 } })} />);
  expect(screen.getByText("420 s")).toBeTruthy();
  expect(screen.getByText("Behind the 5 min target")).toBeTruthy();
});

test("a database with no backup yet says so instead of showing a blank date @002-web @FR-027", async () => {
  await renderInRouter(<DatabasePageView {...base({ db: { ...db, lastBackupAt: null } })} />);
  expect(screen.getByText("None yet")).toBeTruthy();
});

test("a viewer cannot request a restore: the action is disabled with the role it needs @002-web @FR-044 @FR-016", async () => {
  await renderInRouter(<DatabasePageView {...base({ canManage: false })} />);
  expect(screen.getAllByText("Needs admin").length).toBeGreaterThan(0);
});

test("deleting a database asks for confirmation first @002-web @FR-027", async () => {
  let deleted = 0;
  await renderInRouter(
    <DatabasePageView
      {...base({
        onDelete: async () => {
          deleted += 1;
        },
      })}
    />,
  );
  fireEvent.click(screen.getByRole("button", { name: "Delete database" }));
  expect(deleted).toBe(0);
  fireEvent.click(await screen.findByRole("button", { name: "Yes, delete" }));
  await waitFor(() => expect(deleted).toBe(1));
});
