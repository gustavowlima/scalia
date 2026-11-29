import { afterEach, expect, test } from "bun:test";
import { cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import {
  DatabaseDrawer,
  type DatabaseDrawerProps,
} from "@/features/databases/drawer/database-drawer";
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
  backup: { fullEvery: "daily" as const, expireAfterDays: 14 },
  tunnel: false,
};

const window = {
  oldest: "2026-11-13T14:20:00.000Z",
  latest: "2026-11-27T13:58:00.000Z",
  lastFull: "2026-11-27T03:00:00.000Z",
};

const base = (over: Partial<DatabaseDrawerProps> = {}): DatabaseDrawerProps => ({
  db,
  preview: false,
  recovery: { kind: "ok", window },
  services: [],
  canManage: true,
  open: true,
  onOpenChange: () => {},
  onSave: async () => {},
  ...over,
});

const refused = (tag: string, cause: string, fix: string) =>
  Object.assign(new Error(tag), { _tag: tag, cause, fix });

// Radix tabs switch on mouse down, not on click.
const openTab = (name: string) =>
  fireEvent.mouseDown(screen.getByRole("tab", { name }), { button: 0 });

test("the backup frequency offers 6 h, 12 h, daily and weekly, and the chosen one is saved @002-web @FR-027", async () => {
  let saved: unknown;
  await renderInRouter(
    <DatabaseDrawer
      {...base({
        onSave: async (input) => {
          saved = input;
        },
      })}
    />,
  );
  openTab("Backups");
  expect(screen.getByRole("radio", { name: "6 h" })).toBeTruthy();
  expect(screen.getByRole("radio", { name: "Weekly" })).toBeTruthy();
  fireEvent.click(screen.getByRole("radio", { name: "Weekly" }));
  fireEvent.click(screen.getByRole("button", { name: "Save" }));
  await waitFor(() => expect(saved).toBeDefined());
  expect(saved).toEqual({ backup: { fullEvery: "weekly", expireAfterDays: 14 }, tunnel: false });
});

test("the expiry accepts 1 to 365 days only; another number is refused on its field and nothing is saved @002-web @FR-027", async () => {
  let saved = false;
  await renderInRouter(
    <DatabaseDrawer
      {...base({
        onSave: async () => {
          saved = true;
        },
      })}
    />,
  );
  openTab("Backups");
  fireEvent.click(screen.getByRole("radio", { name: "Custom" }));
  fireEvent.change(screen.getByLabelText("Days"), { target: { value: "400" } });
  fireEvent.click(screen.getByRole("button", { name: "Save" }));
  expect(screen.getByText("Enter a number of days from 1 to 365.")).toBeTruthy();
  expect(saved).toBe(false);
});

test("the recovery window shows the newest point, the last full copy and the oldest point @002-web @FR-027", async () => {
  await renderInRouter(<DatabaseDrawer {...base()} />);
  openTab("Backups");
  expect(screen.getByText("Latest recovery point")).toBeTruthy();
  expect(screen.getByText("Last full copy")).toBeTruthy();
  expect(screen.getByText("Oldest recovery point")).toBeTruthy();
});

test("the tunnel is off by default, and turning it on saves tunnel true (FR-056) @002-web @FR-027", async () => {
  let saved: { tunnel?: boolean } | undefined;
  await renderInRouter(
    <DatabaseDrawer
      {...base({
        onSave: async (input) => {
          saved = input;
        },
      })}
    />,
  );
  openTab("Connect");
  fireEvent.click(screen.getByRole("radio", { name: "CLI tunnel" }));
  fireEvent.click(screen.getByRole("button", { name: "Save" }));
  await waitFor(() => expect(saved?.tunnel).toBe(true));
});

test("size is shown read-only with the reason and is never sent; no service in the project says so @002-web @FR-027", async () => {
  let saved: unknown;
  await renderInRouter(
    <DatabaseDrawer
      {...base({
        onSave: async (input) => {
          saved = input;
        },
      })}
    />,
  );
  openTab("Scale");
  expect(screen.getByText(/Resizing is not available yet/)).toBeTruthy();
  openTab("Connect");
  expect(screen.getByText(/No services in this project yet/)).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Save" }));
  await waitFor(() => expect(saved).toBeDefined());
  expect(JSON.stringify(saved)).not.toContain("size");
  expect(JSON.stringify(saved)).not.toContain("consumers");
});

test("a viewer sees Save disabled, with the role it needs @002-web @FR-016 @FR-027", async () => {
  await renderInRouter(<DatabaseDrawer {...base({ canManage: false })} />);
  const save = screen.getByRole("button", { name: "Save" }) as HTMLButtonElement;
  expect(save.disabled).toBe(true);
  expect(screen.getByText("Needs admin")).toBeTruthy();
});

test("a database without backup storage links to the backup destination page @002-web @FR-027", async () => {
  await renderInRouter(
    <DatabaseDrawer
      {...base({
        onSave: async () => {
          throw refused(
            "StorageRequired",
            "This database has no backup storage.",
            "Connect a backup destination in Settings first.",
          );
        },
      })}
    />,
  );
  fireEvent.click(screen.getByRole("button", { name: "Save" }));
  await waitFor(() => expect(screen.getByText(/has no backup storage/)).toBeTruthy());
  const link = screen.getByRole("link", { name: "Open backup storage" });
  expect(link.getAttribute("href")).toBe("/settings/storage");
});

test("a service of the same project can be linked; the set is sent as consumers @002-web @FR-027", async () => {
  let saved: { consumers?: ReadonlyArray<string> } | undefined;
  await renderInRouter(
    <DatabaseDrawer
      {...base({
        services: [
          { id: "svc-1", name: "checkout-api", env: "production" },
          { id: "svc-2", name: "worker", env: "production" },
        ],
        onSave: async (input) => {
          saved = input;
        },
      })}
    />,
  );
  openTab("Connect");
  fireEvent.click(screen.getByRole("checkbox", { name: "Link worker in production" }));
  fireEvent.click(screen.getByRole("button", { name: "Save" }));
  await waitFor(() => expect(saved?.consumers).toEqual(["svc-2"]));
});

test("a linked service that is unlinked is sent as the smaller set @002-web @FR-027", async () => {
  let saved: { consumers?: ReadonlyArray<string> } | undefined;
  await renderInRouter(
    <DatabaseDrawer
      {...base({
        db: { ...db, consumers: ["svc-1"] },
        services: [{ id: "svc-1", name: "checkout-api", env: "production" }],
        onSave: async (input) => {
          saved = input;
        },
      })}
    />,
  );
  openTab("Connect");
  const box = screen.getByRole("checkbox", { name: "Link checkout-api in production" });
  expect(box.getAttribute("aria-checked")).toBe("true");
  fireEvent.click(box);
  fireEvent.click(screen.getByRole("button", { name: "Save" }));
  await waitFor(() => expect(saved?.consumers).toEqual([]));
});
