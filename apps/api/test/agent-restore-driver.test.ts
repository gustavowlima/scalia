import { expect, test } from "bun:test";
import {
  type AgentReply,
  agentRestoreDriver,
  type RestoreOperation,
} from "@/databases/agent-restore-driver";

const recording = (answer: (operation: RestoreOperation) => AgentReply = () => ({ ok: true })) => {
  const sent: Array<RestoreOperation> = [];
  const send = async (operation: RestoreOperation) => {
    sent.push(operation);
    return answer(operation);
  };
  const driver = agentRestoreDriver({
    stanza: "main",
    send,
    portFor: () => 55433,
    checkAttempts: 3,
    pause: async () => {},
  });
  return { driver, sent };
};

const INSTANCE = "0d6c3f2e-1b7a-4e8d-9c4f-2a5b6c7d8e9f";

test("restore sends the restore then the start, with the point in time in UTC to the second", async () => {
  const { driver, sent } = recording();
  await driver.restore(INSTANCE, new Date("2026-11-27T22:49:36.123Z"));
  expect(sent).toEqual([
    { op: "pitr.restore", instance: INSTANCE, stanza: "main", pointInTime: "2026-11-27T22:49:36Z" },
    { op: "pitr.start", instance: INSTANCE, port: 55433 },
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
  expect(passing.sent).toEqual([{ op: "pitr.check", instance: INSTANCE, port: 55433 }]);
  const failing = recording(() => ({ ok: false, cause: "in recovery" }));
  expect(await failing.driver.validate(INSTANCE)).toBe(false);
});

test("switchTo sends nothing to the VM, and discard asks the agent to stop and remove the copy", async () => {
  const { driver, sent } = recording();
  await driver.switchTo(INSTANCE);
  expect(sent).toEqual([]);
  await driver.discard(INSTANCE);
  expect(sent).toEqual([{ op: "pitr.discard", instance: INSTANCE }]);
});

test("validate retries while the restored server is still rejecting connections", async () => {
  let checks = 0;
  const pauses: Array<number> = [];
  const driver = agentRestoreDriver({
    stanza: "main",
    send: async () => {
      checks++;
      return checks < 3 ? { ok: false, cause: "not accepting connections" } : { ok: true };
    },
    portFor: () => 55433,
    pause: async (milliseconds) => {
      pauses.push(milliseconds);
    },
  });
  expect(await driver.validate(INSTANCE)).toBe(true);
  expect(checks).toBe(3);
  expect(pauses).toEqual([1000, 1000]);
});

test("validate gives up after its attempts and reports the instance as not valid", async () => {
  const sent: Array<RestoreOperation> = [];
  const driver = agentRestoreDriver({
    stanza: "main",
    send: async (operation) => {
      sent.push(operation);
      return { ok: false, cause: "in recovery" };
    },
    portFor: () => 55433,
    checkAttempts: 4,
    pause: async () => {},
  });
  expect(await driver.validate(INSTANCE)).toBe(false);
  expect(sent.length).toBe(4);
});
