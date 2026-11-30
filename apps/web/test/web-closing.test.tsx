import { afterEach, expect, test } from "bun:test";
import { cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { ServicesBody } from "@/features/environments/services-screen";
import { replicasOf } from "@/features/metrics/metric-card";
import { ProjectDeploy } from "@/features/projects/project-deploy";
import { NewServiceForm, type NewServiceInput } from "@/features/services/new-service";
import { imageName } from "@/features/services/overview";
import { releaseMeta } from "@/features/services/releases";
import { routes } from "@/lib/routes";
import { renderInRouter } from "./router";

// specs/web-closing: New service (FR-001 to FR-003), the project Deploy (FR-004), release meta (FR-005) and the
// per-replica metrics legend (FR-007).

afterEach(cleanup);

const cancel = routes.envHome({ project: "checkout", env: "production" });
const digest = `sha256:${"9".repeat(64)}`;
const svc = (id: string, name: string) => ({
  id,
  envId: "e1",
  name,
  port: 8080,
  replicas: 1,
  exposed: true,
  healthCheck: { path: "/healthz", intervalSeconds: 10, timeoutSeconds: 2, threshold: 3 },
});

const type = (label: string, value: string) =>
  fireEvent.change(screen.getByLabelText(label), { target: { value } });

test("New service shows the frame's field errors and keeps Create service off @web-closing @FR-002", async () => {
  await renderInRouter(
    <NewServiceForm
      crumbs="checkout / production"
      canCreate
      cancel={cancel}
      onCreate={async () => {}}
    />,
  );
  type("Name", "fraud-score");
  type("Port", "70000");
  type("Replicas", "0");
  type("Health check", "/healthz");
  expect(screen.getByText("Use a port from 1 to 65535.")).toBeTruthy();
  expect(screen.getByText("Run at least 1 replica.")).toBeTruthy();
  expect(
    (screen.getByRole("button", { name: "Create service" }) as HTMLButtonElement).disabled,
  ).toBe(true);
});

test("New service sends the class chosen, and a taken name shows on the field @web-closing @FR-003", async () => {
  const sent: NewServiceInput[] = [];
  await renderInRouter(
    <NewServiceForm
      crumbs="checkout / production"
      canCreate
      cancel={cancel}
      onCreate={async (input) => {
        sent.push(input);
        throw {
          _tag: "SlugTaken",
          cause: "fraud-score is already used here.",
          fix: "Pick another name.",
        };
      }}
    />,
  );
  type("Name", "fraud-score");
  type("Health check", "/healthz");
  fireEvent.click(screen.getByRole("radio", { name: /Custom/ }));
  type("CPU (millicores)", "750");
  type("Memory (MiB)", "1024");
  fireEvent.click(screen.getByRole("button", { name: "Create service" }));
  await waitFor(() =>
    expect(screen.getByText("fraud-score is already used here. Pick another name.")).toBeTruthy(),
  );
  expect(sent[0]).toMatchObject({
    name: "fraud-score",
    port: 8080,
    replicas: 1,
    resourceClass: "custom",
    cpuMillicores: 750,
    memoryMb: 1024,
    healthCheck: { path: "/healthz", timeoutSeconds: 2 },
  });
});

test("a viewer sees New service disabled with the role it needs @web-closing @FR-001", async () => {
  await renderInRouter(
    <NewServiceForm
      crumbs="checkout / production"
      canCreate={false}
      cancel={cancel}
      onCreate={async () => {}}
    />,
  );
  expect(
    (screen.getByRole("button", { name: "Create service" }) as HTMLButtonElement).disabled,
  ).toBe(true);
  expect(screen.getByText(/deployer/)).toBeTruthy();
});

test("an environment without services offers New service in its empty state @web-closing @FR-001", async () => {
  await renderInRouter(
    <ServicesBody
      project={{ id: "p1", orgId: "o1", name: "checkout", slug: "checkout" }}
      env={{ id: "e1", projectId: "p1", name: "production", kind: "standard" }}
      overview={{ envs: [], services: [], releases: [] }}
      action={<a href="/p/checkout/e/production/new-service">New service</a>}
    />,
  );
  expect(screen.getByRole("link", { name: "New service" })).toBeTruthy();
});

test("the project Deploy starts a deploy on the service chosen @web-closing @FR-004", async () => {
  const started: unknown[] = [];
  await renderInRouter(
    <ProjectDeploy
      projectSlug="checkout"
      env="production"
      services={[svc("s1", "checkout-api"), svc("s2", "receipts")]}
      canDeploy
      start={async (input) => {
        started.push(input);
      }}
    />,
  );
  fireEvent.click(screen.getByRole("button", { name: "Deploy" }));
  fireEvent.change(screen.getByLabelText("Image"), {
    target: { value: `registry.example/checkout-api@${digest}` },
  });
  fireEvent.click(screen.getByRole("button", { name: "Deploy image" }));
  await waitFor(() => expect(started).toHaveLength(1));
  expect(started[0]).toEqual({
    serviceId: "s1",
    imageDigest: digest,
    repository: "registry.example/checkout-api",
  });
});

test("the project Deploy with no service points to New service, and a viewer gets it disabled @web-closing @FR-004", async () => {
  await renderInRouter(
    <ProjectDeploy projectSlug="checkout" env="production" services={[]} canDeploy />,
  );
  fireEvent.click(screen.getByRole("button", { name: "Deploy" }));
  expect(screen.getByRole("link", { name: "New service" })).toBeTruthy();
  cleanup();
  await renderInRouter(
    <ProjectDeploy projectSlug="checkout" env="production" services={[]} canDeploy={false} />,
  );
  expect((screen.getByRole("button", { name: "Deploy" }) as HTMLButtonElement).disabled).toBe(true);
});

test("a release reads digest, time and author, and leaves out what it does not carry @web-closing @FR-005", () => {
  const now = new Date(2026, 10, 29, 18, 0).getTime();
  const createdAt = new Date(2026, 10, 29, 14, 2).toISOString();
  expect(
    releaseMeta(
      { number: 42, imageDigest: digest, status: "live", createdAt, author: "Gustavo Lima" },
      now,
    ),
  ).toMatch(/^sha256:99999999 · today .*02.* · Gustavo Lima$/);
  expect(releaseMeta({ number: 41, imageDigest: digest, status: "superseded" }, now)).toBe(
    "sha256:99999999",
  );
  expect(imageName({ imageDigest: digest, repository: "registry.example/team/checkout-api" })).toBe(
    "checkout-api@sha256:99999999…99999",
  );
});

test("each replica gets one colour and one legend entry across the cards @web-closing @FR-007", () => {
  const point = (replica: string) => ({ at: "2026-11-29T10:00:00Z", value: 1, replica });
  const replicas = replicasOf([
    { status: "ok", points: [point("rel-2"), point("rel-1")] },
    { status: "ok", points: [point("rel-1")] },
    { status: "loading" },
  ]);
  expect(replicas.map((r) => r.label)).toEqual(["replica 01", "replica 02"]);
  expect(new Set(replicas.map((r) => r.color)).size).toBe(2);
});
