import { afterEach, expect, test } from "bun:test";
import { cleanup, screen } from "@testing-library/react";
import { EnvRows } from "@/features/environments/env-rows";
import { ServicesBody } from "@/features/environments/services-screen";
import { type ProjectOverview, rollup, stateOf } from "@/features/projects/project-summary";
import { renderInRouter } from "./router";

afterEach(cleanup);

const project = { id: "p1", orgId: "o1", name: "checkout", slug: "checkout" };
const env = { id: "e1", projectId: "p1", name: "production", kind: "standard" as const };
const svc = (id: string, name: string, replicas = 2) => ({
  id,
  envId: "e1",
  name,
  port: 8080,
  replicas,
  exposed: true,
  healthCheck: { path: "/health", intervalSeconds: 10, timeoutSeconds: 2, threshold: 3 },
});
const rel = (serviceId: string, number: number, status: "live" | "failed" | "deploying") => ({
  id: `${serviceId}-${number}`,
  serviceId,
  number,
  imageDigest: `sha256:${"a".repeat(64)}`,
  status,
});

const overview: ProjectOverview = {
  envs: [env],
  services: [svc("s1", "checkout-api", 3), svc("s2", "receipts", 1), svc("s3", "fraud-score")],
  releases: [rel("s1", 41, "live"), rel("s1", 42, "deploying"), rel("s2", 9, "failed")],
};

test("a failed current release shows Health check failed next to its service @002-web @FR-059", async () => {
  await renderInRouter(
    <ServicesBody project={project} env={env} overview={overview} />,
    "/p/checkout/e/production",
  );
  expect(screen.getByText("Health check failed")).toBeTruthy();
  expect(screen.getByText("Release 42 · 3 replicas")).toBeTruthy();
  expect(screen.getByText("No release yet · publish an image by digest")).toBeTruthy();
});

test("the newest release decides the service state, not the older one @002-web @FR-013", () => {
  const r = rollup(overview.services, overview.releases);
  expect(r).toEqual({ count: 3, healthy: 0, deploying: 1, failing: 1 });
  expect(stateOf(r)).toBe("degraded");
});

test("an environment row names its service count and state as one word @002-web @FR-021", async () => {
  await renderInRouter(
    <EnvRows projectSlug="checkout" overview={overview} />,
    "/p/checkout/environments",
  );
  expect(screen.getByText("production")).toBeTruthy();
  expect(screen.getByText("3 services · standard")).toBeTruthy();
  expect(screen.getByText("Failing")).toBeTruthy();
});
