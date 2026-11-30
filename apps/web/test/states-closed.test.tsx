import { afterEach, expect, test } from "bun:test";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen } from "@testing-library/react";
import {
  DatabasePageView,
  type DatabasePageViewProps,
} from "@/features/databases/database-page-view";
import { BackupsTab } from "@/features/databases/drawer/drawer-tabs";
import type { DeviceStatus } from "@/features/device/device-api";
import { DeviceScreen } from "@/features/device/device-screen";
import { routes } from "@/lib/routes";
import { renderInRouter } from "./router";

// The last two open states of T052: S02 without access to an organization, S13 with its backup storage unreachable.

afterEach(cleanup);

test("S02 device without an organization: the cause and the fix, and no approve or deny @002-web @SC-002 @FR-020", () => {
  // The session and the code check are seeded, so the screen asks no network.
  const client = new QueryClient();
  client.setQueryData(["session"], {
    user: { id: "u1", twoFactorEnabled: true },
    session: { id: "s1" },
  });
  const checked: DeviceStatus = {
    kind: "pending",
    request: { deviceName: "Work laptop", requestedAt: null, organizationAccess: false },
  };
  client.setQueryData(["device.check", "WDJB-MJHT"], checked);
  render(
    <QueryClientProvider client={client}>
      <DeviceScreen userCode="WDJB-MJHT" />
    </QueryClientProvider>,
  );
  expect(screen.getByText(/no role in any organization/)).toBeTruthy();
  expect(screen.getByText(/Ask an owner of your organization to invite you/)).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Approve" })).toBeNull();
  expect(screen.queryByRole("button", { name: "Deny" })).toBeNull();
});

const unreachable = { name: "backups", reachable: false, lastTested: "2026-11-29T10:00:00.000Z" };

const page = (db: DatabasePageViewProps["db"]): DatabasePageViewProps => ({
  crumbs: "checkout / production",
  db,
  preview: false,
  canManage: true,
  restore: routes.databaseRestore({ project: "checkout", env: "production", databaseId: "db-1" }),
  drawer: null,
  onConfigure: () => {},
  onDelete: async () => {},
});

const database = {
  id: "db-1",
  envId: "env-1",
  version: "18",
  sizeClass: "small",
  storageId: "st-1",
  status: "ready",
  lastBackupAt: "2026-11-29T09:00:00.000Z",
  walLagS: 3,
};

test("S13 storage unreachable on the database page: backups are failing, why, and the way to storage @002-web @SC-002 @FR-051", async () => {
  await renderInRouter(<DatabasePageView {...page({ ...database, backupStorage: unreachable })} />);
  expect(screen.getByRole("alert").textContent).toContain("Backups are failing");
  expect(document.body.textContent).toContain("“backups”");
  expect(document.body.textContent).toContain("Check its endpoint, credentials and network");
  expect(screen.getByRole("link", { name: "Open backup storage" })).toBeTruthy();
});

test("S13 storage reachable: the database page shows no storage failure @002-web @SC-002 @FR-051", async () => {
  await renderInRouter(
    <DatabasePageView
      {...page({ ...database, backupStorage: { ...unreachable, reachable: true } })}
    />,
  );
  expect(document.body.textContent).not.toContain("Backups are failing");
});

test("S13 storage unreachable in the drawer: the Backups tab says so instead of connected @002-web @SC-002 @FR-051", async () => {
  await renderInRouter(
    <BackupsTab
      frequency="daily"
      onFrequency={() => {}}
      days="14"
      onDays={() => {}}
      daysError={undefined}
      recovery={{ kind: "loading" }}
      storageId="st-1"
      storage={unreachable}
      preview={false}
    />,
  );
  expect(document.body.textContent).toContain("Backups are failing");
  expect(document.body.textContent).not.toContain("Backup storage connected");
  expect(screen.getByRole("link", { name: "Open backup storage" })).toBeTruthy();
});
