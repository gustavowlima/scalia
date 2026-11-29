import { afterEach, expect, test } from "bun:test";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { ActivityEmpty } from "@/features/activity/activity-screen";
import { DatabasePageView } from "@/features/databases/database-page-view";
import { DatabaseDrawer } from "@/features/databases/drawer/database-drawer";
import { CreateEnvironment } from "@/features/environments/new-environment";
import { MetricChartCard } from "@/features/metrics/metric-card";
import { DeployStep } from "@/features/new-project/new-project-flow";
import { ReleasesView } from "@/features/services/releases";
import { routes } from "@/lib/routes";
import { sessionRedirect } from "@/lib/session";
import { renderInRouter } from "./router";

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

test("S02 device approval without 2FA sends the person to security set-up first, then back to the code @002-web @SC-002 @FR-002", () => {
  expect(
    sessionRedirect({ user: { id: "u1", twoFactorEnabled: false } }, "/device?user_code=ABCD-EFGH"),
  ).toEqual(routes.security);
});

// The panel answers env.create with the Conflict its rule writes for a name already in the project.
test("S05 duplicate environment name: the panel's cause and fix show on the name field @002-web @SC-002", async () => {
  const original = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = new Request(input, init);
    const sent = (await request.json()) as { id: string; tag: string };
    expect(sent.tag).toBe("env.create");
    const error = {
      _tag: "Conflict",
      cause: 'environment "staging" already exists in this project',
      fix: "Choose another name for the environment",
    };
    const exit = { _tag: "Failure", cause: [{ _tag: "Fail", error }] };
    return new Response(JSON.stringify([{ _tag: "Exit", requestId: sent.id, exit }]), {
      headers: { "content-type": "application/json" },
    });
  }) as typeof fetch;
  try {
    render(<CreateEnvironment projectId="p1" />);
    fireEvent.click(screen.getByRole("button", { name: "New environment" }));
    fireEvent.change(screen.getByLabelText("Name"), { target: { value: "staging" } });
    fireEvent.click(screen.getByRole("button", { name: "Create" }));
    await waitFor(() =>
      expect(document.body.textContent).toContain(
        'environment "staging" already exists in this project',
      ),
    );
    expect(document.body.textContent).toContain("Choose another name for the environment");
    expect(screen.getByLabelText("Name").getAttribute("aria-invalid")).toBe("true");
  } finally {
    globalThis.fetch = original;
  }
});

test("S08 releases empty: a service with no release says how to create the first @002-web @SC-002", async () => {
  await renderInRouter(<ReleasesView releases={[]} canRollback onRollback={() => {}} />);
  expect(screen.getByText("No release retained")).toBeTruthy();
  expect(screen.getByText(/Publish an image by digest/)).toBeTruthy();
});

test("S09 metrics empty: a series with no point says there is no data, not a blank chart @002-web @SC-002", () => {
  render(
    <MetricChartCard
      title="CPU"
      subtitle="all replicas"
      range={{ from: Date.parse("2026-11-28T00:00:00Z"), to: Date.parse("2026-11-29T00:00:00Z") }}
      state={{ status: "ok", points: [] }}
    />,
  );
  expect(screen.getByText("No data for this period yet.")).toBeTruthy();
});

const previewDb = {
  id: "db-1",
  envId: "env-1",
  version: "17",
  sizeClass: "small",
  storageId: null,
  status: "ready",
  lastBackupAt: null,
  walLagS: null,
};

test("S13 database in a preview: the page says previews have no backups @002-web @SC-002", async () => {
  await renderInRouter(
    <DatabasePageView
      crumbs="checkout / pr-12"
      db={previewDb}
      preview
      canManage
      restore={routes.databaseRestore({ project: "checkout", env: "pr-12", databaseId: "db-1" })}
      drawer={null}
      onConfigure={() => {}}
      onDelete={async () => {}}
    />,
  );
  expect(screen.getByText("No backups in a preview environment")).toBeTruthy();
});

const drawerProps = {
  recovery: { kind: "loading" } as const,
  canManage: true,
  open: true,
  onOpenChange: () => {},
  onSave: async () => {},
};
// Radix tabs switch on mouse down, not on click.
const openTab = (name: string) =>
  fireEvent.mouseDown(screen.getByRole("tab", { name }), { button: 0 });

test("Database drawer in a preview: the Backups tab says there are no backups, not a missing storage @002-web @SC-002", async () => {
  await renderInRouter(<DatabaseDrawer {...drawerProps} db={previewDb} preview services={[]} />);
  openTab("Backups");
  expect(
    screen.getByText(/This is a preview environment, so this database has no backups/),
  ).toBeTruthy();
  expect(screen.queryByText(/has no backup storage/)).toBeNull();
});

test("Database drawer: a service without access is shown unlinked, next to the one that has it @002-web @SC-002", async () => {
  await renderInRouter(
    <DatabaseDrawer
      {...drawerProps}
      db={{ ...previewDb, consumers: ["svc-api"] }}
      preview={false}
      services={[
        { id: "svc-api", name: "api", env: "production" },
        { id: "svc-worker", name: "worker", env: "production" },
      ]}
    />,
  );
  openTab("Connect");
  expect(
    screen.getByRole("checkbox", { name: "Link api in production" }).getAttribute("aria-checked"),
  ).toBe("true");
  expect(
    screen
      .getByRole("checkbox", { name: "Link worker in production" })
      .getAttribute("aria-checked"),
  ).toBe("false");
});
