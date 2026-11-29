import { expect, spyOn, test } from "bun:test";
import { createManagedDatabase } from "@/databases/create";
import {
  applyRestoreStep,
  createRestoreJob,
  type RestoreDriver,
  type RestoreJob,
  restoreAt,
} from "@/databases/restore";
import type { StorageConnection } from "@/storage/connection";

const validated: StorageConnection = {
  endpoint: "https://s3.example.com",
  bucket: "acme-backups",
  region: "us-east-1",
  prefix: "acme/shop/prod/db/",
  objectLock: true,
  credentialSecretName: "STORAGE_ACCESS_KEY",
  status: "validated",
};

const standard = { name: "prod", kind: "standard" as const };
const preview = { name: "pr-42", kind: "preview" as const };

test("a non-preview database without a storage connection is refused with a fix", () => {
  const result = createManagedDatabase({
    environment: standard,
    version: 18,
    sizeClass: "small",
    storageConnection: null,
  });
  expect(result.ok).toBe(false);
  if (!result.ok) expect(result.fix).toContain("storage connect");
});

test("a non-preview database with a connection that failed validation is refused", () => {
  const result = createManagedDatabase({
    environment: standard,
    version: 18,
    sizeClass: "small",
    storageConnection: { ...validated, status: "failed" },
  });
  expect(result.ok).toBe(false);
});

test("a preview database without a storage connection is accepted with no backup", () => {
  const result = createManagedDatabase({
    environment: preview,
    version: 18,
    sizeClass: "nano",
    storageConnection: null,
  });
  expect(result).toEqual({
    ok: true,
    value: {
      environment: "pr-42",
      version: 18,
      sizeClass: "nano",
      storageConnection: null,
      connectionSecret: "DATABASE_URL",
      backup: "none",
      status: "creating",
    },
  });
});

test("a database returns the connection as a secret name, never a value", () => {
  const result = createManagedDatabase({
    environment: standard,
    version: 18,
    sizeClass: "medium",
    storageConnection: validated,
  });
  expect(result.ok).toBe(true);
  if (result.ok) {
    expect(result.value.connectionSecret).toBe("DATABASE_URL");
    expect(JSON.stringify(result.value)).not.toContain("postgres://");
    expect(result.value.backup).toBe("pitr");
  }
});

test("versions outside the proposed list and the custom class are refused", () => {
  expect(
    createManagedDatabase({
      environment: preview,
      version: 15,
      sizeClass: "nano",
      storageConnection: null,
    }).ok,
  ).toBe(false);
  expect(
    createManagedDatabase({
      environment: preview,
      version: 18,
      sizeClass: "custom",
      storageConnection: null,
    }).ok,
  ).toBe(false);
});

const now = new Date("2026-11-27T12:00:00Z");
const DAY = 24 * 60 * 60 * 1000;

test("a restore to a future time is refused", () => {
  const result = restoreAt(new Date(now.getTime() + 60_000), now);
  expect(result.ok).toBe(false);
});

test("a restore outside the retention window is refused, and the default is 7 days", () => {
  expect(restoreAt(new Date(now.getTime() - 8 * DAY), now).ok).toBe(false);
  expect(restoreAt(new Date(now.getTime() - 6 * DAY), now).ok).toBe(true);
  expect(restoreAt(new Date(now.getTime() - 7 * DAY), now).ok).toBe(true);
  expect(restoreAt(new Date(now.getTime() - 8 * DAY), now, 30).ok).toBe(true);
});

const fakeDriver = () => {
  const calls: string[] = [];
  const driver: RestoreDriver = {
    restore: async (instanceId) => {
      calls.push(`restore:${instanceId}`);
    },
    validate: async (instanceId) => {
      calls.push(`validate:${instanceId}`);
      return true;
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

const newJob = (): RestoreJob => {
  const created = createRestoreJob({
    id: "restore-1",
    instanceId: "shop-prod-restore-1",
    pointInTime: new Date(now.getTime() - 60_000),
    now,
  });
  if (!created.ok) throw new Error(created.cause);
  return created.value;
};

// Applies a step and returns the job, failing the test when the step is refused.
const step = async (
  job: RestoreJob,
  to: Parameters<typeof applyRestoreStep>[1],
  driver: RestoreDriver,
  confirmation?: Parameters<typeof applyRestoreStep>[3],
): Promise<RestoreJob> => {
  const outcome = await applyRestoreStep(job, to, driver, confirmation);
  if (!outcome.ok) throw new Error(outcome.cause);
  return outcome.job;
};

test("a restore never switches without confirmation", async () => {
  const { driver, calls } = fakeDriver();
  let job = newJob();
  job = await step(job, "restoring", driver);
  job = await step(job, "validating", driver);
  job = await step(job, "awaiting_confirmation", driver);

  const refused = await applyRestoreStep(job, "switched", driver);
  expect(refused.ok).toBe(false);
  if (!refused.ok) expect(refused.job.phase).toBe("awaiting_confirmation");
  expect(calls).not.toContain("switch:shop-prod-restore-1");

  const blank = await applyRestoreStep(job, "switched", driver, { confirmed: true, by: " " });
  expect(blank.ok).toBe(false);

  const confirmed = await applyRestoreStep(job, "switched", driver, {
    confirmed: true,
    by: "gustavo",
  });
  expect(confirmed.ok && confirmed.job.phase).toBe("switched");
  expect(calls.filter((call) => call.startsWith("switch:"))).toEqual([
    "switch:shop-prod-restore-1",
  ]);
});

test("a repeated step is not repeated", async () => {
  const { driver, calls } = fakeDriver();
  let job = newJob();
  job = await step(job, "restoring", driver);
  const again = await applyRestoreStep(job, "restoring", driver);
  expect(again.ok && again.applied).toBe(false);
  expect(calls.filter((call) => call.startsWith("restore:"))).toHaveLength(1);
});

test("a failed step keeps the phase, so the next call resumes it", async () => {
  const { driver, calls } = fakeDriver();
  let attempts = 0;
  const flaky: RestoreDriver = {
    ...driver,
    restore: async (instanceId) => {
      attempts += 1;
      if (attempts === 1) throw new Error("pgBackRest exit 1");
      calls.push(`restore:${instanceId}`);
    },
  };
  const job = newJob();
  const failed = await applyRestoreStep(job, "restoring", flaky);
  expect(failed.ok).toBe(false);
  if (!failed.ok) {
    expect(failed.job.phase).toBe("pending");
    // The raw text is kept for the operator in detail; the cause names the step only.
    expect(failed.cause).toBe("step restoring failed");
    expect(failed.cause).not.toContain("pgBackRest exit 1");
    expect(failed.detail).toContain("pgBackRest exit 1");
  }
  const resumed = await step(job, "restoring", flaky);
  expect(resumed.phase).toBe("restoring");
  expect(calls).toEqual(["restore:shop-prod-restore-1"]);
});

test("a failed validation keeps the restore in validating, where it can be discarded", async () => {
  const { driver, calls } = fakeDriver();
  const failing: RestoreDriver = { ...driver, validate: async () => false };
  let job = newJob();
  job = await step(job, "restoring", failing);
  const outcome = await applyRestoreStep(job, "validating", failing);
  expect(outcome.ok).toBe(false);
  if (!outcome.ok) expect(outcome.job.phase).toBe("validating");
  job = await step(outcome.job, "validating", driver);
  job = await step(job, "discarded", driver);
  expect(job.phase).toBe("discarded");
  expect(calls).toContain("discard:shop-prod-restore-1");
});

test("an illegal jump is refused without calling the driver", async () => {
  const { driver, calls } = fakeDriver();
  const outcome = await applyRestoreStep(newJob(), "validating", driver);
  expect(outcome.ok).toBe(false);
  expect(calls).toEqual([]);
});

test("a failed validation can be discarded straight away, without validating again", async () => {
  const { driver, calls } = fakeDriver();
  const failing: RestoreDriver = { ...driver, validate: async () => false };
  let job = newJob();
  job = await step(job, "restoring", failing);
  const failed = await applyRestoreStep(job, "validating", failing);
  expect(failed.ok).toBe(false);
  const discarded = await applyRestoreStep(failed.job, "discarded", driver);
  expect(discarded.ok).toBe(true);
  expect(discarded.job.phase).toBe("discarded");
  expect(calls).toContain("discard:shop-prod-restore-1");
});

test("the raw error of a failed restore step is logged through Effect, and the outcome keeps it", async () => {
  const { driver } = fakeDriver();
  const throwing: RestoreDriver = {
    ...driver,
    restore: async () => {
      throw new Error("pgBackRest exit 9");
    },
  };
  const lines: string[] = [];
  const spy = spyOn(console, "log").mockImplementation((...args: unknown[]) => {
    lines.push(args.map(String).join(" "));
  });
  let failed: Awaited<ReturnType<typeof applyRestoreStep>>;
  try {
    failed = await applyRestoreStep(newJob(), "restoring", throwing);
  } finally {
    spy.mockRestore();
  }
  expect(failed.ok).toBe(false);
  if (!failed.ok) expect(failed.detail).toContain("pgBackRest exit 9");
  // The log names the error class only (telemetry-safe); the raw text stays in the outcome detail.
  expect(lines.some((line) => line.includes("pgBackRest exit 9"))).toBe(false);
  expect(lines.some((line) => line.includes("stopped with an error (Error)"))).toBe(true);
});

// Bug postgres-version-default: the CLI's default version, 18, was refused, while 18 is the one Postgres the image, the unit and
// the restore plan run. Versions 16 and 17 have no image, so they are refused.
test("Postgres 18, the image's version and the CLI default, is accepted; 16 and 17 are refused", () => {
  const create = (version: number) =>
    createManagedDatabase({
      environment: preview,
      version,
      sizeClass: "nano",
      storageConnection: null,
    }).ok;
  expect(create(18)).toBe(true);
  expect(create(16)).toBe(false);
  expect(create(17)).toBe(false);
});
