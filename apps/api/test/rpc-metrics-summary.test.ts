import { expect, test } from "bun:test";
import { Exit } from "effect";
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
