import { expect, test } from "bun:test";
import {
  checkDeletable,
  checkEnvironmentNameFree,
  checkProjectSlugFree,
  checkServiceNameFree,
  createEnvironment,
  createProject,
  createService,
  type HealthCheck,
  type Outcome,
} from "@/projects/rules";

const health: HealthCheck = {
  path: "/healthz",
  intervalSeconds: 10,
  timeoutSeconds: 2,
  threshold: 3,
};

const service = (overrides: Partial<Parameters<typeof createService>[0]> = {}) =>
  createService({
    envId: "env-1",
    name: "web",
    port: 8080,
    replicas: 2,
    healthCheck: health,
    resourceClass: "small",
    exposed: true,
    ...overrides,
  });

// Returns the refusal, failing the test when the outcome was accepted.
const refusal = <T>(outcome: Outcome<T>) => {
  if (outcome.ok) throw new Error("expected a refusal, got an accepted outcome");
  return outcome.error;
};

const expectExplained = (error: { cause: string; fix: string }) => {
  expect(error.cause.length).toBeGreaterThan(0);
  expect(error.fix.length).toBeGreaterThan(0);
};

test("a valid project, environment and service are accepted", () => {
  const project = createProject({ orgId: "org-1", name: "Shop", slug: "shop" });
  expect(project).toEqual({ ok: true, value: { orgId: "org-1", name: "Shop", slug: "shop" } });

  const env = createEnvironment({ projectId: "proj-1", name: "production", kind: "standard" });
  expect(env.ok).toBe(true);

  expect(service().ok).toBe(true);
});

test("an invalid slug is refused with cause and fix", () => {
  for (const slug of ["My App", "ab", "a".repeat(41), "under_score"]) {
    const error = refusal(createProject({ orgId: "org-1", name: "Shop", slug }));
    expect(error._tag).toBe("ValidationError");
    expect(error).toMatchObject({ field: "slug" });
    expectExplained(error);
  }
});

test("project names allow 1 to 80 characters without control characters", () => {
  expect(createProject({ orgId: "o", name: "a", slug: "shop" }).ok).toBe(true);
  expect(createProject({ orgId: "o", name: "a".repeat(80), slug: "shop" }).ok).toBe(true);
  expectExplained(refusal(createProject({ orgId: "o", name: "", slug: "shop" })));
  expectExplained(refusal(createProject({ orgId: "o", name: "a".repeat(81), slug: "shop" })));
  expectExplained(refusal(createProject({ orgId: "o", name: "bad\nname", slug: "shop" })));
});

test("a preview environment cannot be named prod or production", () => {
  for (const name of ["prod", "production", "Prod"]) {
    const error = refusal(createEnvironment({ projectId: "p", name, kind: "preview" }));
    expect(error._tag).toBe("ValidationError");
    expectExplained(error);
  }
  expect(createEnvironment({ projectId: "p", name: "prod", kind: "standard" }).ok).toBe(true);
  expect(createEnvironment({ projectId: "p", name: "pr-42", kind: "preview" }).ok).toBe(true);
});

test("a duplicate slug in the same organization is a Conflict", () => {
  const existing = [{ orgId: "org-1", slug: "shop" }];
  const error = refusal(checkProjectSlugFree(existing, "org-1", "shop"));
  expect(error._tag).toBe("Conflict");
  expectExplained(error);
  expect(checkProjectSlugFree(existing, "org-2", "shop").ok).toBe(true);
});

test("duplicate environment and service names are Conflicts", () => {
  const envs = [{ projectId: "proj-1", name: "staging" }];
  expect(refusal(checkEnvironmentNameFree(envs, "proj-1", "staging"))._tag).toBe("Conflict");
  expect(checkEnvironmentNameFree(envs, "proj-2", "staging").ok).toBe(true);

  const services = [{ envId: "env-1", name: "web" }];
  expect(refusal(checkServiceNameFree(services, "env-1", "web"))._tag).toBe("Conflict");
  expect(checkServiceNameFree(services, "env-2", "web").ok).toBe(true);
});

test("port 0 and port 70000 are refused, the bounds are accepted", () => {
  for (const port of [0, 70000, 1.5]) {
    const error = refusal(service({ port }));
    expect(error).toMatchObject({ _tag: "ValidationError", field: "port" });
    expectExplained(error);
  }
  expect(service({ port: 1 }).ok).toBe(true);
  expect(service({ port: 65535 }).ok).toBe(true);
});

test("replicas 0 is refused, and so is anything above the cap of 30", () => {
  expect(refusal(service({ replicas: 0 })).cause).toContain("replicas 0");
  expect(refusal(service({ replicas: 31 }))._tag).toBe("ValidationError");
  expect(service({ replicas: 30 }).ok).toBe(true);
});

test("a health check path must start with / and contain no whitespace or quotes", () => {
  for (const path of ["healthz", '/health"', "/health z", "/health'"]) {
    const error = refusal(service({ healthCheck: { ...health, path } }));
    expect(error).toMatchObject({ _tag: "ValidationError", field: "healthCheck.path" });
    expectExplained(error);
  }
});

test("a resource class must be a slug", () => {
  expect(refusal(service({ resourceClass: "Big Box" }))).toMatchObject({ field: "resourceClass" });
  expect(service({ resourceClass: "gpu-small" }).ok).toBe(true);
});

test("a project or environment with running services cannot be deleted", () => {
  const error = refusal(checkDeletable("project", "proj-1", ["svc-1", "svc-2"]));
  expect(error._tag).toBe("InUse");
  expect(error.cause).toContain("svc-1");
  expectExplained(error);
  expect(refusal(checkDeletable("environment", "env-1", ["svc-3"]))._tag).toBe("InUse");
  expect(checkDeletable("environment", "env-1", []).ok).toBe(true);
});
