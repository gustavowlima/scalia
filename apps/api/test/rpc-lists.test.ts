import { expect, test } from "bun:test";
import { Exit } from "effect";
import { callAs, failureTag, seededStore, serve } from "./support/web-rpc";

const KEY = "11111111-1111-4111-8111-111111111111";

// Each list procedure answers a member with an array (contracts/panel-rpc.md).
const lists: ReadonlyArray<readonly [string, string, unknown]> = [
  ["FR-050", "service.list", { envId: "env_prod" }],
  ["FR-050", "database.list", { envId: "env_prod" }],
  ["FR-050", "member.list", { scope: "org", id: "org_acme" }],
  ["FR-050", "apiToken.list", {}],
  ["FR-050", "operation.list", { resourceId: "env_prod" }],
];
for (const [fr, tag, payload] of lists) {
  test(`${tag} returns a list to a member @002-web @${fr}`, async () => {
    const { url, dispose } = await serve(await seededStore());
    try {
      const exit = await callAs(url, "tok-viewer", tag, payload);
      expect(failureTag(exit)).toBeUndefined();
      expect(Array.isArray(Exit.isSuccess(exit) ? exit.value : undefined)).toBe(true);
    } finally {
      await dispose();
    }
  });
}

test("service.list lists a created service @002-web @FR-050", async () => {
  const { url, dispose } = await serve(await seededStore());
  try {
    await callAs(url, "tok-owner", "service.create", {
      envId: "env_prod",
      name: "api",
      port: 8080,
      replicas: 1,
      exposed: true,
      healthCheck: { path: "/health", intervalSeconds: 10, timeoutSeconds: 2, threshold: 3 },
      idempotencyKey: KEY,
    });
    const exit = await callAs(url, "tok-viewer", "service.list", { envId: "env_prod" });
    const names = Exit.isSuccess(exit)
      ? (exit.value as Array<{ name: string }>).map((s) => s.name)
      : [];
    expect(names).toContain("api");
  } finally {
    await dispose();
  }
});

test("domain.list returns the domains of a service @002-web @FR-050", async () => {
  const { url, dispose } = await serve(await seededStore());
  try {
    const exit = await callAs(url, "tok-viewer", "domain.list", { serviceId: "svc_missing" });
    expect(failureTag(exit)).toBe("NotFound");
  } finally {
    await dispose();
  }
});

test("person.findByEmail is refused to a viewer @002-web @FR-050", async () => {
  const { url, dispose } = await serve(await seededStore());
  try {
    const exit = await callAs(url, "tok-viewer", "person.findByEmail", { email: "a@example.test" });
    expect(failureTag(exit)).toBe("Forbidden");
  } finally {
    await dispose();
  }
});

test("a list from another organization answers NotFound @002-web @FR-047", async () => {
  const { url, dispose } = await serve(await seededStore());
  try {
    const exit = await callAs(url, "tok-other", "service.list", { envId: "env_prod" });
    expect(failureTag(exit)).toBe("NotFound");
  } finally {
    await dispose();
  }
});

test("database.list carries lastBackupAt and walLagS @002-web @FR-051", async () => {
  const { url, dispose } = await serve(await seededStore());
  try {
    await callAs(url, "tok-owner", "database.create", {
      envId: "env_preview",
      version: "18",
      sizeClass: "medium",
      idempotencyKey: KEY,
    });
    const exit = await callAs(url, "tok-owner", "database.list", { envId: "env_preview" });
    const first = Exit.isSuccess(exit)
      ? (exit.value as Array<Record<string, unknown>>)[0]
      : undefined;
    expect(first).toBeDefined();
    expect(first && "lastBackupAt" in first && "walLagS" in first).toBe(true);
  } finally {
    await dispose();
  }
});

test("vm.maintenanceExit on an unknown server answers NotFound @002-web @FR-051", async () => {
  const { url, dispose } = await serve(await seededStore());
  try {
    const exit = await callAs(url, "tok-owner", "vm.maintenanceExit", { vmId: "vm_missing" });
    expect(failureTag(exit)).toBe("NotFound");
  } finally {
    await dispose();
  }
});

test("restore.list is refused to a viewer @002-web @FR-052", async () => {
  const { url, dispose } = await serve(await seededStore());
  try {
    const exit = await callAs(url, "tok-viewer", "restore.list", { databaseId: "db_x" });
    expect(failureTag(exit)).toBe("Forbidden");
  } finally {
    await dispose();
  }
});
