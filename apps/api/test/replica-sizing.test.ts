import { expect, test } from "bun:test";
import { classLimits } from "@scalia/domain";
import { sizingOf } from "@/deploy/replica-start";
import type { ServiceRecord } from "@/rpc/store";

// Bug (assessed 2026-11-28, sc004 run): a service created with a named class stores only the class name, so the scheduler's
// sizing refused it with "has no memory or CPU size". A named class is sized from the class table; custom keeps what it recorded.
const base: ServiceRecord = {
  id: "svc_api",
  scope: { scopeType: "project", scopeId: "prj_web" },
  envId: "env_prod",
  name: "api",
  port: 8080,
  replicas: 1,
  exposed: false,
  healthCheck: { path: "/", intervalSeconds: 10, timeoutSeconds: 2, threshold: 3 },
};

test("a named class sizes its replicas from the class table, not from recorded numbers", () => {
  const limits = classLimits("small");
  expect(limits.ok).toBe(true);
  if (!limits.ok) return;
  expect(sizingOf({ ...base, resourceClass: "small" })).toEqual({
    ok: true,
    value: { memoryMb: limits.value.memoryMb, cpuMillicores: limits.value.cpuMillicores },
  });
});

test("a custom service is sized by the numbers it recorded", () => {
  expect(sizingOf({ ...base, resourceClass: "custom", cpuMillicores: 500, memoryMb: 512 })).toEqual(
    { ok: true, value: { memoryMb: 512, cpuMillicores: 500 } },
  );
});
