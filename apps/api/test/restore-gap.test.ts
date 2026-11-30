import { expect, test } from "bun:test";
import { Exit } from "effect";
import { createRestoreJob, restoreAt } from "@/databases/restore";
import { callAs, failureTag, seededStore, serve } from "./support/web-rpc";

// A point-in-time restore inside the interval with no WAL (spec 005-database-backup-reliability, FR-020, data-model.md): the WAL a drop
// left out cannot be replayed, so the restore is refused before anything runs, with the times that are possible.
const NOW = new Date("2026-11-30T12:00:00Z");
const at = (time: string) => new Date(`2026-11-30T${time}Z`);

const closed = { from: at("09:00:00"), to: at("10:00:00") };
const open = { from: at("09:00:00"), to: null };

test("a point inside a closed interval is refused, naming the time from which a restore is possible again @005-database-backup-reliability @FR-020", () => {
  const refused = restoreAt(at("09:30:00"), NOW, undefined, closed);
  expect(refused.ok).toBe(false);
  if (refused.ok) return;
  expect(refused.cause).toContain("2026-11-30T09:30:00");
  expect(refused.cause).toContain("2026-11-30T09:00:00");
  expect(refused.cause).toContain("2026-11-30T10:00:00");
  expect(refused.fix).toContain("2026-11-30T10:00:00");
  expect(refused.fix).toContain("before 2026-11-30T09:00:00");
});

test("the start of the interval is inside it, and the end is not: WAL is missing from the first until the full backup @005-database-backup-reliability @FR-020", () => {
  expect(restoreAt(at("09:00:00"), NOW, undefined, closed).ok).toBe(false);
  expect(restoreAt(at("09:59:59"), NOW, undefined, closed).ok).toBe(false);
  expect(restoreAt(at("10:00:00"), NOW, undefined, closed).ok).toBe(true);
  expect(restoreAt(at("08:59:59"), NOW, undefined, closed).ok).toBe(true);
});

test("with the interval still open every point from its start is refused, and the fix says to run a full backup @005-database-backup-reliability @FR-020", () => {
  const refused = restoreAt(at("11:59:00"), NOW, undefined, open);
  expect(refused.ok).toBe(false);
  if (refused.ok) return;
  expect(refused.fix.toLowerCase()).toContain("full backup");
  expect(refused.fix).toContain("before 2026-11-30T09:00:00");
  expect(restoreAt(at("08:00:00"), NOW, undefined, open).ok).toBe(true);
});

test("with no interval the restore is checked as before @005-database-backup-reliability @FR-020", () => {
  expect(restoreAt(at("09:30:00"), NOW).ok).toBe(true);
  expect(restoreAt(at("09:30:00"), NOW, undefined, { from: null, to: null }).ok).toBe(true);
});

test("a restore job is not created for a point inside the interval @005-database-backup-reliability @FR-020", () => {
  const input = { id: "r-1", instanceId: "r-1", now: NOW, walGap: closed };
  expect(createRestoreJob({ ...input, pointInTime: at("09:30:00") }).ok).toBe(false);
  expect(createRestoreJob({ ...input, pointInTime: at("10:30:00") }).ok).toBe(true);
});

test("database.restore refuses the point before it creates a restore or sends anything to the agent @005-database-backup-reliability @FR-020", async () => {
  const store = await seededStore();
  const srv = await serve(store);
  try {
    const created = await callAs(srv.url, "tok-owner", "database.create", {
      envId: "env_preview",
      version: "18",
      sizeClass: "medium",
      idempotencyKey: "22222222-2222-4222-8222-222222222222",
    });
    const id = Exit.isSuccess(created) ? (created.value as { id: string }).id : "db_missing";
    const record = await store.databases.get(id);
    if (record === undefined) throw new Error("the database was not created");
    const hoursAgo = (hours: number) => new Date(Date.now() - hours * 3_600_000).toISOString();
    // A drop left the repository with no WAL from four hours ago until a full backup three hours ago.
    await store.databases.put({ ...record, walGapFrom: hoursAgo(4), walGapTo: hoursAgo(3) });

    const inside = await callAs(srv.url, "tok-owner", "database.restore", {
      databaseId: id,
      pointInTime: hoursAgo(3.5),
    });
    expect(failureTag(inside)).toBe("OutsideRetention");
    expect(await store.restores.list(id)).toEqual([]);

    const after = await callAs(srv.url, "tok-owner", "database.restore", {
      databaseId: id,
      pointInTime: hoursAgo(1),
    });
    expect(failureTag(after)).not.toBe("OutsideRetention");
    expect((await store.restores.list(id)).length).toBe(1);
  } finally {
    await srv.dispose();
  }
});
