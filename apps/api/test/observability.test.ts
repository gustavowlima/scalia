import { expect, test } from "bun:test";
import { Forbidden, ValidationError } from "@scalia/contracts";
import type { Principal, Target } from "@/authz/procedures";
import { buildLogQuery, buildMetricsQuery, LOG_WINDOW_MAX_MS } from "@/observability/query";
import { tenantFor } from "@/observability/tenant";

const DAY_MS = 86_400_000;
const viewerOfA: Principal = { grants: [{ scopeType: "org", scopeId: "org_a", role: "viewer" }] };
const scopeInA: Target = {
  orgId: "org_a",
  projectId: "prj_1",
  environmentId: "env_1",
  serviceId: "svc_1",
};

test("tenantFor derives the tenant from the organization membership", () => {
  expect(tenantFor(viewerOfA, scopeInA)).toEqual({ orgId: "org_a" });
});

test("tenantFor refuses a scope outside the principal's organization", () => {
  const outside: Target = { ...scopeInA, orgId: "org_b" };
  const refused = tenantFor(viewerOfA, outside);
  expect(refused).toBeInstanceOf(Forbidden);
  if (refused instanceof Forbidden) expect(refused.fix.length).toBeGreaterThan(0);
});

test("tenantFor refuses a project-only grant, since membership of the organization is unknown", () => {
  const projectOnly: Principal = {
    grants: [{ scopeType: "project", scopeId: "prj_1", role: "viewer" }],
  };
  expect(tenantFor(projectOnly, scopeInA)).toBeInstanceOf(Forbidden);
});

test("tenantFor ignores a tenant id sent alongside the scope", () => {
  const body = { ...scopeInA, tenantId: "org_b" };
  expect(tenantFor(viewerOfA, body)).toEqual({ orgId: "org_a" });
});

const input = {
  tenant: { orgId: "org_a" },
  serviceId: "svc_1",
  from: new Date("2026-11-20T00:00:00Z"),
  to: new Date("2026-11-27T00:00:00Z"),
  limit: 5000,
};

test("buildLogQuery builds a structured query bound to the tenant", () => {
  expect(buildLogQuery({ ...input, release: "r12" })).toEqual({
    kind: "logs",
    tenantId: "org_a",
    serviceId: "svc_1",
    release: "r12",
    window: { from: "2026-11-20T00:00:00.000Z", to: "2026-11-27T00:00:00.000Z" },
    limit: 5000,
  });
});

test("buildLogQuery refuses a window longer than 7 days", () => {
  expect(LOG_WINDOW_MAX_MS).toBe(7 * DAY_MS);
  expect(() => buildLogQuery({ ...input, from: new Date("2026-11-19T23:59:59Z") })).toThrow(
    ValidationError,
  );
  expect(() => buildLogQuery({ ...input, from: new Date("2026-11-20T00:00:01Z") })).not.toThrow();
});

test("buildMetricsQuery allows 30 days and refuses a longer window", () => {
  const from = new Date("2026-10-28T00:00:00Z");
  expect(() => buildMetricsQuery({ ...input, from })).not.toThrow();
  expect(() => buildMetricsQuery({ ...input, from: new Date("2026-10-27T23:00:00Z") })).toThrow(
    ValidationError,
  );
});

test("buildLogQuery refuses an unbounded query, a reversed window, an empty tenant and a bad limit", () => {
  expect(() => buildLogQuery({ ...input, from: undefined as unknown as Date })).toThrow(
    ValidationError,
  );
  expect(() => buildLogQuery({ ...input, from: new Date("nope") })).toThrow(ValidationError);
  expect(() => buildLogQuery({ ...input, to: input.from })).toThrow(ValidationError);
  expect(() => buildLogQuery({ ...input, tenant: { orgId: "" } })).toThrow(ValidationError);
  expect(() => buildLogQuery({ ...input, limit: 5001 })).toThrow(ValidationError);
  expect(() => buildLogQuery({ ...input, limit: 0 })).toThrow(ValidationError);
});
