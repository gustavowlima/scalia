import { afterEach, expect, test } from "bun:test";
import { cleanup, screen } from "@testing-library/react";
import { alertsOf, recentDeploysOf } from "@/features/dashboard/dashboard-rules";
import { DashboardBody } from "@/features/dashboard/dashboard-screen";
import type { ProjectEntry } from "@/features/projects/use-project-list";
import { renderInRouter } from "./router";

afterEach(cleanup);

const project = (id: string, slug: string) => ({ id, orgId: "o1", name: slug, slug });
const env = (id: string, projectId: string, name: string) => ({
  id,
  projectId,
  name,
  kind: "standard" as const,
});
const svc = (id: string, envId: string, name: string) => ({
  id,
  envId,
  name,
  port: 8080,
  replicas: 2,
  exposed: true,
  healthCheck: { path: "/healthz", intervalSeconds: 10, timeoutSeconds: 2, threshold: 3 },
});
const rel = (serviceId: string, number: number, status: string) => ({
  id: `${serviceId}-${number}`,
  serviceId,
  number,
  imageDigest: `sha256:${"b".repeat(64)}`,
  status,
});

const entries: ProjectEntry[] = [
  {
    project: project("p2", "customer-portal"),
    overviewFailed: false,
    overview: {
      envs: [env("e2", "p2", "production")],
      services: [svc("s2", "e2", "portal")],
      releases: [rel("s2", 7, "live")],
    },
  },
  {
    project: project("p1", "billing-core"),
    overviewFailed: false,
    overview: {
      envs: [env("e1", "p1", "production")],
      services: [svc("s1", "e1", "receipts"), svc("s3", "e1", "ledger")],
      releases: [rel("s1", 10, "failed"), rel("s3", 4, "live")],
    },
  },
];

const summary = { services: 3, healthy: 2, alerts: 1, servers: 6 };

test("the dashboard shows the four summary numbers from the panel @002-web @FR-031", async () => {
  await renderInRouter(<DashboardBody summary={summary} entries={entries} />, "/");
  expect(screen.getByText("Services")).toBeTruthy();
  expect(screen.getByText("3")).toBeTruthy();
  expect(screen.getAllByText("Healthy").length).toBeGreaterThan(0);
  expect(screen.getByText("Alerts")).toBeTruthy();
  expect(screen.getByText("Servers")).toBeTruthy();
  expect(screen.getByText("6")).toBeTruthy();
});

test("recent projects list the ones that need attention first @002-web @FR-031", async () => {
  await renderInRouter(<DashboardBody summary={summary} entries={entries} />, "/");
  const text = document.body.textContent ?? "";
  expect(text.indexOf("billing-core")).toBeLessThan(text.indexOf("customer-portal"));
});

test("alerts name the service that failed its health check, and recent deploys its release @002-web @FR-031", async () => {
  await renderInRouter(<DashboardBody summary={summary} entries={entries} />, "/");
  expect(screen.getByText("receipts failed its health check")).toBeTruthy();
  expect(screen.getByText("receipts · release 10")).toBeTruthy();
  expect(alertsOf(entries).map((a) => a.serviceName)).toEqual(["receipts"]);
  expect(recentDeploysOf(entries)[0]?.serviceName).toBe("receipts");
});

test("a dashboard with no project names the next action @002-web @FR-031", async () => {
  await renderInRouter(
    <DashboardBody
      summary={{ services: 0, healthy: 0, alerts: 0, servers: 0 }}
      entries={[]}
      canCreate
    />,
    "/",
  );
  expect(screen.getByText("No projects yet")).toBeTruthy();
  expect(screen.getByRole("link", { name: "New project" }).getAttribute("href")).toBe(
    "/projects/new",
  );
});
