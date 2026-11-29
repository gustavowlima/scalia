import { expect, test } from "bun:test";
import type { RestoreOperation } from "@scalia/contracts";
import { Effect, Schedule } from "effect";
import {
  type AgentReply,
  agentRestoreDriver,
  routedRestoreDriver,
} from "@/databases/agent-restore-driver";

const recording = (answer: (operation: RestoreOperation) => AgentReply = () => ({ ok: true })) => {
  const sent: Array<RestoreOperation> = [];
  const send = (operation: RestoreOperation) =>
    Effect.sync(() => {
      sent.push(operation);
      return answer(operation);
    });
  const driver = agentRestoreDriver({ source: SOURCE, send, checkSchedule: Schedule.recurs(2) });
  return { driver, sent };
};

const INSTANCE = "0d6c3f2e-1b7a-4e8d-9c4f-2a5b6c7d8e9f";
const SOURCE = "11111111-2222-4333-8444-555555555555";

test("restore sends the restore then the start, with the point in time in UTC to the second", async () => {
  const { driver, sent } = recording();
  await driver.restore(INSTANCE, new Date("2026-11-27T22:49:36.123Z"));
  expect(sent).toEqual([
    { op: "pitr.restore", instance: INSTANCE, source: SOURCE, pointInTime: "2026-11-27T22:49:36Z" },
    { op: "pitr.start", instance: INSTANCE, source: SOURCE },
  ]);
});

test("a refused restore step stops the step with the agent's cause, so the job records it", async () => {
  const { driver } = recording((operation) =>
    operation.op === "pitr.restore"
      ? { ok: false, cause: "no backup before the target" }
      : { ok: true },
  );
  await expect(driver.restore(INSTANCE, new Date("2026-11-27T22:49:36Z"))).rejects.toThrow(
    "no backup before the target",
  );
});

test("validate is true only when the agent's check passes", async () => {
  const passing = recording();
  expect(await passing.driver.validate(INSTANCE)).toBe(true);
  expect(passing.sent).toEqual([{ op: "pitr.check", instance: INSTANCE }]);
  const failing = recording(() => ({ ok: false, cause: "in recovery" }));
  expect(await failing.driver.validate(INSTANCE)).toBe(false);
});

// Before T068 moved restores into the database's container, switchTo sent nothing: the copy was a separate server the panel
// would route to. Now the copy becomes the database on its VM, so the services keep the database's address.
test("switchTo makes the copy the database on its VM, and discard asks the agent to remove the copy", async () => {
  const { driver, sent } = recording();
  await driver.switchTo(INSTANCE);
  expect(sent).toEqual([{ op: "pitr.switch", instance: INSTANCE, source: SOURCE }]);
  await driver.discard(INSTANCE);
  expect(sent.at(-1)).toEqual({ op: "pitr.discard", instance: INSTANCE });
});

test("validate retries while the restored server is still rejecting connections, pausing between checks", async () => {
  let checks = 0;
  const stamps: Array<number> = [];
  const driver = agentRestoreDriver({
    source: SOURCE,
    send: () =>
      Effect.sync(() => {
        stamps.push(Date.now());
        checks++;
        return checks < 3 ? { ok: false, cause: "not accepting connections" } : { ok: true };
      }),
    // A short spacing keeps the test fast; the production schedule is one second.
    checkSchedule: Schedule.spaced("20 millis").pipe(Schedule.upTo({ times: 5 })),
  });
  expect(await driver.validate(INSTANCE)).toBe(true);
  expect(checks).toBe(3);
  const gaps = stamps.slice(1).map((at, index) => at - (stamps[index] ?? at));
  expect(gaps.length).toBe(2);
  expect(Math.min(...gaps)).toBeGreaterThanOrEqual(15);
});

test("validate gives up after its attempts and reports the instance as not valid", async () => {
  const sent: Array<RestoreOperation> = [];
  const driver = agentRestoreDriver({
    source: SOURCE,
    send: (operation) =>
      Effect.sync(() => {
        sent.push(operation);
        return { ok: false, cause: "in recovery" } as const;
      }),
    // Schedule.recurs(n) retries n times after the first attempt: 4 attempts in all.
    checkSchedule: Schedule.recurs(3),
  });
  expect(await driver.validate(INSTANCE)).toBe(false);
  expect(sent.length).toBe(4);
});

test("the routed driver drives the VM each restore's database runs on, resolved per restore", async () => {
  const resolved: string[] = [];
  const first = recording();
  const routed = routedRestoreDriver(async (instanceId) => {
    resolved.push(instanceId);
    return first.driver;
  });
  await routed.switchTo(INSTANCE);
  await routed.discard(INSTANCE);
  expect(resolved).toEqual([INSTANCE, INSTANCE]);
  expect(first.sent.map((operation) => operation.op)).toEqual(["pitr.switch", "pitr.discard"]);
  await expect(
    routedRestoreDriver(async () => {
      throw new Error("restore r has no database on a VM");
    }).restore(INSTANCE, new Date()),
  ).rejects.toThrow("no database on a VM");
});
