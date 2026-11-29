import { expect, test } from "bun:test";
import { Exit } from "effect";
import { callAs, failureTag, seededStore, serve } from "./support/web-rpc";

const KEY = "22222222-2222-4222-8222-222222222222";

const withDatabase = async () => {
  const srv = await serve(await seededStore());
  const created = await callAs(srv.url, "tok-owner", "database.create", {
    envId: "env_preview",
    version: "17",
    sizeClass: "medium",
    idempotencyKey: KEY,
  });
  const id = Exit.isSuccess(created) ? (created.value as { id: string }).id : "db_missing";
  return { ...srv, id };
};

test("database.update stores the backup schedule and expiry @002-web @FR-027", async () => {
  const { url, dispose, id } = await withDatabase();
  try {
    const exit = await callAs(url, "tok-owner", "database.update", {
      id,
      backup: { fullEvery: "12h", expireAfterDays: 30 },
    });
    expect(failureTag(exit)).toBeUndefined();
    expect(Exit.isSuccess(exit) ? (exit.value as { backup?: unknown }).backup : undefined).toEqual({
      fullEvery: "12h",
      expireAfterDays: 30,
    });
  } finally {
    await dispose();
  }
});

test("an expiry outside 1..365 days is a ValidationError @002-web @FR-027", async () => {
  const { url, dispose, id } = await withDatabase();
  try {
    const exit = await callAs(url, "tok-owner", "database.update", {
      id,
      backup: { fullEvery: "daily", expireAfterDays: 0 },
    });
    expect(failureTag(exit)).toBe("ValidationError");
  } finally {
    await dispose();
  }
});

test("database.recoveryWindow returns oldest, latest and last full copy @002-web @FR-027", async () => {
  const { url, dispose, id } = await withDatabase();
  try {
    const exit = await callAs(url, "tok-owner", "database.recoveryWindow", { id });
    expect(failureTag(exit)).toBeUndefined();
    const value = Exit.isSuccess(exit) ? (exit.value as Record<string, unknown>) : {};
    expect(Object.keys(value).sort()).toEqual(["lastFull", "latest", "oldest"]);
  } finally {
    await dispose();
  }
});

test("a viewer cannot change the backup schedule @002-web @FR-027", async () => {
  const { url, dispose, id } = await withDatabase();
  try {
    const exit = await callAs(url, "tok-viewer", "database.update", { id, tunnel: true });
    expect(failureTag(exit)).toBe("Forbidden");
  } finally {
    await dispose();
  }
});
