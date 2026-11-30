import { expect, test } from "bun:test";
import { Exit } from "effect";
import { callAs, failureTag, seededStore, serve } from "./support/web-rpc";

const KEY = "22222222-2222-4222-8222-222222222222";

const withDatabase = async () => {
  const srv = await serve(await seededStore());
  const created = await callAs(srv.url, "tok-owner", "database.create", {
    envId: "env_preview",
    version: "18",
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

// Spec 005-database-backup-reliability: the field of the last backup, which reached the screens empty because nothing wrote it, now
// carries what the agent reported. No screen changes: the summary and the recovery window already read it.
test("the database list and the recovery window carry the last backup the agent reported, and stay empty before one @005-database-backup-reliability @FR-007", async () => {
  const store = await seededStore();
  const srv = await serve(store);
  try {
    const created = await callAs(srv.url, "tok-owner", "database.create", {
      envId: "env_preview",
      version: "18",
      sizeClass: "medium",
      idempotencyKey: KEY,
    });
    const id = Exit.isSuccess(created) ? (created.value as { id: string }).id : "db_missing";
    const summary = async () => {
      const exit = await callAs(srv.url, "tok-owner", "database.list", { envId: "env_preview" });
      const list = Exit.isSuccess(exit)
        ? (exit.value as ReadonlyArray<{
            id: string;
            lastBackupAt: string | null;
            walLagS: number | null;
          }>)
        : [];
      return list.find((database) => database.id === id);
    };
    const latest = async () => {
      const exit = await callAs(srv.url, "tok-owner", "database.recoveryWindow", { id });
      return Exit.isSuccess(exit) ? (exit.value as { latest: string | null }).latest : "failed";
    };

    expect(await summary()).toMatchObject({ lastBackupAt: null, walLagS: null });
    expect(await latest()).toBeNull();

    // What a report from the agent leaves on the row.
    const record = await store.databases.get(id);
    if (record === undefined) throw new Error("the database was not created");
    await store.databases.put({ ...record, lastBackupAt: "2026-11-30T09:00:00.000Z", walLagS: 3 });

    expect(await summary()).toMatchObject({ lastBackupAt: "2026-11-30T09:00:00.000Z", walLagS: 3 });
    expect(await latest()).toBe("2026-11-30T09:00:00.000Z");
  } finally {
    await srv.dispose();
  }
});
