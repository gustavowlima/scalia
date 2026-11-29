import { expect, test } from "bun:test";
import { Effect, Exit } from "effect";
import type { MetricsStoreShape } from "@/observability/metrics-store";
import { callAs, failureTag, seededStore, serve } from "./support/web-rpc";

test("org.summary returns the Dashboard counts to a member @002-web @FR-054", async () => {
  const { url, dispose } = await serve(await seededStore());
  try {
    const exit = await callAs(url, "tok-viewer", "org.summary", { orgId: "org_acme" });
    expect(failureTag(exit)).toBeUndefined();
    const value = Exit.isSuccess(exit) ? (exit.value as Record<string, unknown>) : {};
    for (const key of ["services", "healthy", "alerts", "servers"]) expect(key in value).toBe(true);
  } finally {
    await dispose();
  }
});

test("metrics.query accepts the server scope with a range @002-web @FR-054", async () => {
  const { url, dispose } = await serve(await seededStore());
  try {
    const exit = await callAs(url, "tok-owner", "metrics.query", {
      scope: "server",
      vmId: "vm_missing",
      series: "cpu",
      range: "24h",
    });
    expect(failureTag(exit)).toBe("NotFound");
  } finally {
    await dispose();
  }
});

// T079: metrics.query reads the service's replicas from the metrics store, through PromQL built from its releases only.
const recordingMetrics = () => {
  const asked: string[] = [];
  const metrics: MetricsStoreShape = {
    write: () => Effect.void,
    range: (query) =>
      Effect.sync(() => {
        asked.push(query.promql);
        return [{ at: "2026-11-29T12:00:00.000Z", value: 0.5, replica: "rel_1-0" }];
      }),
  };
  return { asked, metrics };
};

const withService = async () => {
  const store = await seededStore();
  await store.services.put({
    id: "svc_api",
    scope: { scopeType: "project", scopeId: "prj_web" },
    envId: "env_prod",
    name: "api",
  });
  await store.releases.put({
    id: "rel_1",
    serviceId: "svc_api",
    number: 1,
    imageDigest: `sha256:${"a".repeat(64)}`,
    status: "live",
  });
  return store;
};

const window = { from: "2026-11-29T11:00:00.000Z", to: "2026-11-29T12:00:00.000Z" };

test("metrics.query returns the service's points, read only for its releases' replicas @002-web @FR-054", async () => {
  const { asked, metrics } = recordingMetrics();
  const { url, dispose } = await serve(await withService(), { metrics });
  try {
    const exit = await callAs(url, "tok-viewer", "metrics.query", {
      serviceId: "svc_api",
      series: "cpu",
      ...window,
    });
    expect(failureTag(exit)).toBeUndefined();
    expect(Exit.isSuccess(exit) ? exit.value : undefined).toEqual([
      { at: "2026-11-29T12:00:00.000Z", value: 0.5, replica: "rel_1-0" },
    ]);
    expect(asked).toEqual([
      'sum by (replica) (rate(scalia_replica_cpu_seconds_total{replica=~"(rel_1)-[0-9]+"}[60s]))',
    ]);
  } finally {
    await dispose();
  }
});

test("metrics.query refuses a series outside the list, before the store is asked", async () => {
  const { asked, metrics } = recordingMetrics();
  const { url, dispose } = await serve(await withService(), { metrics });
  try {
    const exit = await callAs(url, "tok-viewer", "metrics.query", {
      serviceId: "svc_api",
      series: 'cpu"} or vector(1',
      ...window,
    });
    expect(failureTag(exit)).toBe("ValidationError");
    expect(asked).toEqual([]);
  } finally {
    await dispose();
  }
});

test("without a metrics store, metrics.query is a Conflict that names the setting to fix", async () => {
  const { url, dispose } = await serve(await withService());
  try {
    const exit = await callAs(url, "tok-viewer", "metrics.query", {
      serviceId: "svc_api",
      series: "memory",
      ...window,
    });
    expect(failureTag(exit)).toBe("Conflict");
  } finally {
    await dispose();
  }
});

test("a member of another organization cannot read the service's metrics", async () => {
  const { asked, metrics } = recordingMetrics();
  const { url, dispose } = await serve(await withService(), { metrics });
  try {
    const exit = await callAs(url, "tok-other", "metrics.query", {
      serviceId: "svc_api",
      series: "cpu",
      ...window,
    });
    expect(failureTag(exit)).toBe("Forbidden");
    expect(asked).toEqual([]);
  } finally {
    await dispose();
  }
});
