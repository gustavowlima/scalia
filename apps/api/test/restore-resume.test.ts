import { expect, test } from "bun:test";
import type { RestoreDriver, RestoreJob } from "@/databases/restore";
import { resumeOpenRestores } from "@/databases/resume";
import { createInMemoryStore } from "@/rpc/store";

const fakeDriver = (validation: boolean) => {
  const calls: Array<string> = [];
  const driver: RestoreDriver = {
    restore: async (instanceId) => {
      calls.push(`restore:${instanceId}`);
    },
    validate: async (instanceId) => {
      calls.push(`validate:${instanceId}`);
      return validation;
    },
    switchTo: async (instanceId) => {
      calls.push(`switch:${instanceId}`);
    },
    discard: async (instanceId) => {
      calls.push(`discard:${instanceId}`);
    },
  };
  return { driver, calls };
};

const jobAt = (
  id: string,
  phase: RestoreJob["phase"],
  completed: RestoreJob["completed"],
): RestoreJob => ({
  id,
  instanceId: `${id}-instance`,
  pointInTime: new Date("2026-11-27T10:00:00Z"),
  phase,
  completed,
});

// A restart after the restore finished but before the validation was recorded: the restore is not run again.
test("a restarted restore validates and stops awaiting confirmation, without restoring twice", async () => {
  const store = createInMemoryStore();
  await store.restores.put({
    id: "rst_1",
    databaseId: "db_1",
    job: jobAt("rst_1", "restoring", ["pending", "restoring"]),
  });
  const { driver, calls } = fakeDriver(true);
  const report = await resumeOpenRestores(store, driver);
  expect(report.resumed).toEqual(["rst_1"]);
  expect(calls).toEqual(["validate:rst_1-instance"]);
  const stored = await store.restores.get("rst_1");
  expect(stored?.job.phase).toBe("awaiting_confirmation");
});

test("a restore that fails validation stays in validating and is reported with its cause", async () => {
  const store = createInMemoryStore();
  await store.restores.put({
    id: "rst_2",
    databaseId: "db_1",
    job: jobAt("rst_2", "restoring", ["pending", "restoring"]),
  });
  const { driver } = fakeDriver(false);
  const report = await resumeOpenRestores(store, driver);
  expect(report.resumed).toEqual([]);
  expect(report.stopped[0]?.restoreId).toBe("rst_2");
  expect(report.stopped[0]?.cause).toContain("validation failed");
  expect((await store.restores.get("rst_2"))?.job.phase).toBe("validating");
});

test("switched and discarded restores are not resumed", async () => {
  const store = createInMemoryStore();
  await store.restores.put({
    id: "rst_3",
    databaseId: "db_1",
    job: jobAt("rst_3", "discarded", ["pending", "restoring", "validating", "discarded"]),
  });
  const { driver, calls } = fakeDriver(true);
  const report = await resumeOpenRestores(store, driver);
  expect(report.resumed).toEqual([]);
  expect(calls).toEqual([]);
});
