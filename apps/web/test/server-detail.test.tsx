import { afterEach, expect, test } from "bun:test";
import { cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import {
  capacityText,
  type ServerDetailProps,
  ServerDetailView,
  uptimeText,
} from "@/features/servers/detail/server-detail-view";
import { renderInRouter } from "./router";

afterEach(cleanup);

const vm = (state: string) => ({
  id: "vm-1",
  orgId: "org-1",
  name: "vm-app-01",
  roles: ["worker"],
  state,
});

const quiet = {
  cpu: { kind: "loading" as const },
  memory: { kind: "loading" as const },
  io_write: { kind: "loading" as const },
};

const base = (over: Partial<ServerDetailProps> = {}): ServerDetailProps => ({
  vm: vm("ready"),
  missing: false,
  canManage: true,
  range: "24h",
  onRange: () => {},
  metrics: quiet,
  onAct: async () => {},
  ...over,
});

const refused = (tag: string, cause: string, fix: string) =>
  Object.assign(new Error(tag), { _tag: tag, cause, fix });

test("the health sentence says what the panel reports for the server @002-web @FR-033", async () => {
  await renderInRouter(<ServerDetailView {...base({ vm: vm("ready") })} />);
  expect(screen.getByText("Running normally")).toBeTruthy();
});

test("a server that stopped answering reads as not answering @002-web @FR-033", async () => {
  await renderInRouter(<ServerDetailView {...base({ vm: vm("unreachable") })} />);
  expect(screen.getByText("Not answering")).toBeTruthy();
});

test("Pause new deploys is offered while online, and Resume once paused @002-web @FR-033", async () => {
  await renderInRouter(<ServerDetailView {...base({ vm: vm("ready") })} />);
  expect(screen.getByRole("button", { name: "Pause" })).toBeTruthy();
  cleanup();
  await renderInRouter(<ServerDetailView {...base({ vm: vm("cordoned") })} />);
  expect(screen.getByRole("button", { name: "Resume" })).toBeTruthy();
});

test("a viewer sees the server actions disabled, with the role they need @002-web @FR-016", async () => {
  await renderInRouter(<ServerDetailView {...base({ canManage: false })} />);
  const pause = screen.getByRole("button", { name: "Pause" }) as HTMLButtonElement;
  expect(pause.disabled).toBe(true);
  expect(screen.getAllByText("Needs owner or admin").length).toBeGreaterThan(0);
});

test("a drain the panel refuses shows the blocker and its fix on Services, and marks the tab @002-web @FR-033", async () => {
  await renderInRouter(
    <ServerDetailView
      {...base({
        onAct: async () => {
          throw refused(
            "DrainWouldBreakAvailability",
            "checkout-api would drop to 1 of 3 replicas, below its minimum of 2.",
            "Add a server to its pool or lower its minimum replicas, then try again.",
          );
        },
      })}
    />,
  );
  fireEvent.click(screen.getByRole("button", { name: "Move" }));
  await waitFor(() =>
    expect(screen.getAllByText(/Add a server to its pool/).length).toBeGreaterThan(0),
  );
  const services = screen.getByRole("tab", { name: /Services/ });
  expect(services.getAttribute("data-pending")).toBe("true");
  fireEvent.mouseDown(services, { button: 0 });
  await waitFor(() => expect(screen.getByText(/checkout-api would drop to 1 of 3/)).toBeTruthy());
});

test("a metric the panel cannot answer shows its cause and fix in place of the chart @002-web @FR-033", async () => {
  await renderInRouter(
    <ServerDetailView
      {...base({
        metrics: {
          ...quiet,
          cpu: {
            kind: "error",
            error: {
              tag: "NotImplemented",
              cause: 'metrics.query: no metrics store is connected for series "cpu" over 24h',
              fix: "Connect the metrics store and read the series with this query",
            },
          },
        },
      })}
    />,
  );
  expect(screen.getByText(/no metrics store is connected/)).toBeTruthy();
  expect(screen.getByText(/Connect the metrics store/)).toBeTruthy();
});

test("Decommission asks for confirmation before it runs @002-web @FR-028", async () => {
  let runs = 0;
  await renderInRouter(
    <ServerDetailView
      {...base({
        vm: vm("maintenance"),
        onAct: async (action) => {
          if (action === "decommission") runs += 1;
        },
      })}
    />,
  );
  fireEvent.click(screen.getByRole("button", { name: "Decommission" }));
  expect(runs).toBe(0);
  fireEvent.click(await screen.findByRole("button", { name: "Yes, decommission" }));
  await waitFor(() => expect(runs).toBe(1));
});

test("a server the caller cannot see reads as not found, without a stack trace @002-web @FR-047", async () => {
  await renderInRouter(<ServerDetailView {...base({ vm: undefined, missing: true })} />);
  expect(screen.getByText("Server not found")).toBeTruthy();
  expect(document.body.textContent).not.toContain("stack");
});

test("a server with no contact for more than 60 s reads as not answering, even when the panel says ready @002-web @FR-033", async () => {
  const stale = new Date(Date.now() - 90_000).toISOString();
  await renderInRouter(
    <ServerDetailView {...base({ vm: { ...vm("ready"), lastSeenAt: stale } })} />,
  );
  expect(screen.getByText("Not answering")).toBeTruthy();
});

test("the services tab lists what runs on the server, with its replicas and status @002-web @FR-033", async () => {
  await renderInRouter(
    <ServerDetailView
      {...base({
        services: [{ serviceId: "svc-1", name: "checkout-api", replicas: 2, status: "live" }],
      })}
    />,
  );
  fireEvent.mouseDown(screen.getByRole("tab", { name: "Services" }), { button: 0 });
  expect(screen.getByText("checkout-api")).toBeTruthy();
  expect(screen.getByText("2 replicas here")).toBeTruthy();
});

test("the components show the agent, edge and Docker versions the server reports @002-web @FR-033", async () => {
  await renderInRouter(
    <ServerDetailView
      {...base({
        vm: {
          ...vm("ready"),
          versions: { agent: "0.9.2", edge: "2.8.4", docker: "27.3.1" },
        },
      })}
    />,
  );
  expect(screen.getByText("0.9.2")).toBeTruthy();
  expect(screen.getByText("2.8.4")).toBeTruthy();
  expect(screen.getByText("27.3.1")).toBeTruthy();
});

// T047 drain-blocked state (frames RNa8cYeYcG, 9MrOHcyenO, _iGzI9Ho-S): the drain preview from vm.services drives it.
const blockedServices = [
  {
    serviceId: "svc-1",
    name: "checkout-api",
    replicas: 2,
    status: "live",
    project: "checkout",
    environment: "production",
    totalReplicas: 3,
    movable: false,
    moveBlock: {
      cause: "no worker VM outside the drain set can take the replicas",
      fix: "Add a worker VM, or cancel the drain",
    },
  },
  {
    serviceId: "svc-2",
    name: "checkout-web",
    replicas: 1,
    status: "live",
    project: "checkout",
    environment: "production",
    totalReplicas: 2,
    movable: true,
  },
];

test("a server whose services cannot move says so on Overview, and offers the blockers @002-web @FR-033", async () => {
  await renderInRouter(<ServerDetailView {...base({ services: blockedServices })} />);
  expect(screen.getByRole("button", { name: "Try again" })).toBeTruthy();
  expect(screen.getByText("Blocked by 1 service")).toBeTruthy();
  expect(screen.getByRole("alert").textContent).toContain("1 service have nowhere else to run");
  expect(screen.getByRole("tab", { name: /Services/ }).getAttribute("data-pending")).toBe("true");
  fireEvent.click(screen.getByRole("button", { name: "See blocking services" }));
  await waitFor(() => expect(screen.getByText("Blocks the move · 1")).toBeTruthy());
  expect(screen.getByText("Can move · 1")).toBeTruthy();
  expect(screen.getByText("2 of 3")).toBeTruthy();
  expect(screen.getAllByText("checkout / production").length).toBe(2);
});

test("the Services tab filters the services by name @002-web @FR-033", async () => {
  await renderInRouter(<ServerDetailView {...base({ services: blockedServices })} />);
  fireEvent.mouseDown(screen.getByRole("tab", { name: /Services/ }), { button: 0 });
  await waitFor(() => expect(screen.getByText("checkout-web")).toBeTruthy());
  fireEvent.change(screen.getByLabelText("Filter services"), { target: { value: "api" } });
  expect(screen.queryByText("checkout-web")).toBeNull();
  expect(screen.getByText("checkout-api")).toBeTruthy();
});

test("a server with services that can all move keeps Move and no blocked callout @002-web @FR-033", async () => {
  await renderInRouter(
    <ServerDetailView
      {...base({ services: [blockedServices[1] as (typeof blockedServices)[1]] })}
    />,
  );
  expect(screen.getByRole("button", { name: "Move" })).toBeTruthy();
  expect(screen.queryByRole("alert")).toBeNull();
  expect(screen.getByRole("tab", { name: /Services/ }).getAttribute("data-pending")).toBeNull();
});

// T047: uptime and capacity from the boot report.
test("the server's uptime and capacity read in plain units @002-web @FR-033", () => {
  const now = Date.parse("2026-11-29T04:00:00.000Z");
  expect(uptimeText("2026-11-26T01:00:00.000Z", now)).toBe("3 d 3 h");
  expect(uptimeText("2026-11-29T02:30:00.000Z", now)).toBe("1 h 30 min");
  expect(capacityText({ cpus: 4, memoryMb: 8192, diskMb: 51200 })).toBe(
    "4 CPUs · 8 GB memory · 50 GB disk",
  );
});
