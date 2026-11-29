import { expect, test } from "bun:test";
import {
  COMMAND_CHARACTER_LIMIT,
  checkCommandLength,
  platformChanges,
} from "@/rpc/platform-values-procedures";

// spec 003 (FR-002, FR-009): the whole-command length check and the list of changes the audit records. The audit call
// itself is covered over the RPC (test/rpc.test.ts).

test("a command of exactly 4096 characters in total is accepted; one more is refused and names the field", () => {
  const atLimit = ["a".repeat(COMMAND_CHARACTER_LIMIT)];
  expect(checkCommandLength(atLimit)).toBeUndefined();
  const over = ["a".repeat(COMMAND_CHARACTER_LIMIT), "b"];
  const error = checkCommandLength(over);
  expect(error?.field).toBe("command");
  expect(error?.cause).toContain(`${COMMAND_CHARACTER_LIMIT + 1} characters`);
});

test("a value that is the same as the recorded one is not a change", () => {
  const recorded = { command: ["node"], runUser: 10001, pidsLimit: 256 };
  expect(platformChanges(recorded, { runUser: 10001, pidsLimit: 256 })).toEqual([]);
  expect(platformChanges(recorded, { command: ["node"] })).toEqual([]);
});

test("an absent value is not a change: the update does not clear what is recorded", () => {
  const recorded = { command: ["node"], runUser: 10001, pidsLimit: 256 };
  expect(platformChanges(recorded, {})).toEqual([]);
});

test("a changed run user records its previous and new value", () => {
  const changes = platformChanges({ runUser: 10001 }, { runUser: 10002 });
  expect(changes).toEqual([{ field: "runUser", detail: "field=runUser from=10001 to=10002" }]);
});

test("the first value of a field records 'none' as its previous value", () => {
  const changes = platformChanges({}, { pidsLimit: 256 });
  expect(changes).toEqual([{ field: "pidsLimit", detail: "field=pidsLimit from=none to=256" }]);
});

test("a changed command is recorded without its argv, so no credential reaches the trail", () => {
  const changes = platformChanges(
    { command: ["node"] },
    { command: ["node", "--token", "secret-argv"] },
  );
  expect(changes).toEqual([
    { field: "command", detail: "field=command changed (value not recorded)" },
  ]);
  expect(changes[0]?.detail).not.toContain("secret-argv");
});
