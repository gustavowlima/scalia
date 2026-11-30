import { expect, test } from "bun:test";
import { Exit } from "effect";
import { callAs, seededStore, serve } from "./support/web-rpc";

// Bug dashboard-alerts-count: the Alerts tile counted every service without a live release, so a service never deployed
// (or one deploying) was an "open alert" while the Alerts list, which shows failed releases, said "No open alerts".
test("org.summary counts as alerts only failed current releases and servers that need attention @002-web @FR-031", async () => {
  const store = await seededStore();
  const service = (id: string) =>
    store.services.put({
      id,
      scope: { scopeType: "project", scopeId: "prj_web" },
      envId: "env_prod",
      name: id,
      port: 8080,
      replicas: 1,
      exposed: true,
      healthCheck: { path: "/health", intervalSeconds: 10, timeoutSeconds: 2, threshold: 3 },
    });
  const release = (serviceId: string, number: number, status: "live" | "failed" | "deploying") =>
    store.releases.put({
      id: `${serviceId}-${number}`,
      serviceId,
      number,
      imageDigest: `sha256:${"a".repeat(64)}`,
      status,
    });
  await service("svc_new"); // no release: nothing running, not an alert
  await service("svc_first"); // first deploy still running: not an alert
  await release("svc_first", 1, "deploying");
  await service("svc_failed");
  await release("svc_failed", 1, "failed"); // the newest release failed: one alert
  await store.vms.put({
    id: "vm_1",
    orgId: "org_acme",
    name: "w1",
    roles: ["worker"],
    state: "unreachable",
  });

  const { url, dispose } = await serve(store);
  try {
    const exit = await callAs(url, "tok-owner", "org.summary", { orgId: "org_acme" });
    const value = Exit.isSuccess(exit) ? (exit.value as Record<string, number>) : {};
    expect(value.alerts).toBe(2);
  } finally {
    await dispose();
  }
});
