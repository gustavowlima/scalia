import { expect, test } from "bun:test";
import { Exit } from "effect";
import { callAs, failureTag, seededStore, serve } from "./support/web-rpc";

const KEY = (n: number) => `33333333-3333-4333-8333-${String(n).padStart(12, "0")}`;

test("audit.page pages with cursor and limit @002-web @FR-055", async () => {
  const { url, dispose } = await serve(await seededStore());
  try {
    for (const n of [1, 2, 3]) {
      await callAs(url, "tok-owner", "env.create", {
        projectId: "prj_web",
        name: `e${n}`,
        kind: "standard",
        idempotencyKey: KEY(n),
      });
    }
    const first = await callAs(url, "tok-owner", "audit.page", { orgId: "org_acme", limit: 2 });
    expect(failureTag(first)).toBeUndefined();
    const page = Exit.isSuccess(first)
      ? (first.value as { events: unknown[]; cursor?: string })
      : undefined;
    expect(page?.events).toHaveLength(2);
    expect(typeof page?.cursor).toBe("string");
  } finally {
    await dispose();
  }
});

test("audit.page filters by outcome @002-web @FR-055", async () => {
  const { url, dispose } = await serve(await seededStore());
  try {
    await callAs(url, "tok-viewer", "project.create", {
      orgId: "org_acme",
      name: "X",
      slug: "denied",
    });
    const exit = await callAs(url, "tok-owner", "audit.page", {
      orgId: "org_acme",
      outcome: "denied",
      limit: 10,
    });
    const page = Exit.isSuccess(exit)
      ? (exit.value as { events: Array<{ outcome: string }> })
      : undefined;
    expect(page?.events.length).toBeGreaterThan(0);
    expect(page?.events.every((e) => e.outcome === "denied")).toBe(true);
  } finally {
    await dispose();
  }
});

test("audit.page filters by action @002-web @FR-055", async () => {
  const { url, dispose } = await serve(await seededStore());
  try {
    await callAs(url, "tok-owner", "env.create", {
      projectId: "prj_web",
      name: "filtered",
      kind: "standard",
      idempotencyKey: KEY(40),
    });
    await callAs(url, "tok-viewer", "project.create", {
      orgId: "org_acme",
      name: "Y",
      slug: "other-action",
    });
    const exit = await callAs(url, "tok-owner", "audit.page", {
      orgId: "org_acme",
      action: "env.create",
      limit: 50,
    });
    const page = Exit.isSuccess(exit)
      ? (exit.value as { events: Array<{ action: string }> })
      : undefined;
    expect(page?.events.length).toBeGreaterThan(0);
    expect(page?.events.every((e) => e.action === "env.create")).toBe(true);
  } finally {
    await dispose();
  }
});

test("audit.page keeps events at or after from @002-web @FR-055", async () => {
  const { url, dispose } = await serve(await seededStore());
  try {
    await callAs(url, "tok-owner", "env.create", {
      projectId: "prj_web",
      name: "timed",
      kind: "standard",
      idempotencyKey: KEY(41),
    });
    const past = await callAs(url, "tok-owner", "audit.page", {
      orgId: "org_acme",
      from: "2000-01-01T00:00:00.000Z",
      limit: 50,
    });
    const future = await callAs(url, "tok-owner", "audit.page", {
      orgId: "org_acme",
      from: "2999-01-01T00:00:00.000Z",
      limit: 50,
    });
    const count = (exit: typeof past) =>
      Exit.isSuccess(exit) ? (exit.value as { events: unknown[] }).events.length : -1;
    expect(count(past)).toBeGreaterThan(0);
    expect(count(future)).toBe(0);
  } finally {
    await dispose();
  }
});
