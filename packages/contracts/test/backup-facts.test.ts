import { expect, test } from "bun:test";
import { Schema } from "effect";
import { AgentBackupFactsPayload, AgentBackupFactsRpc, DatabaseBackupFacts } from "@/agent";
import { ExecQuery, ExecReply, QUERY_NAMES } from "@/agent-exec";
import { AgentOperation } from "@/agent-operations";

// The facts of one database's backup, as the agent reports them (spec 005-database-backup-reliability, contracts/rpc.md).
const facts = {
  databaseId: "01a22c0f-4f85-763c-965c-1bfa884ae29e",
  lastBackup: { type: "full" as const, finishedAt: "2026-11-30T17:00:12Z" },
  lastFullBackupAt: "2026-11-30T17:00:12Z",
  archive: {
    lagSeconds: 0,
    failedSinceLastSuccess: 0,
    lastArchivedAt: "2026-11-30T17:00:40Z",
  },
  walDroppedAt: null,
};
const decode = Schema.decodeUnknownSync(DatabaseBackupFacts);
const decodePayload = Schema.decodeUnknownSync(AgentBackupFactsPayload);

test("a complete report is accepted, and so is one with no backup, no archive time and no drop @005-database-backup-reliability @FR-009", () => {
  expect(decode(facts)).toEqual(facts);
  const empty = {
    ...facts,
    lastBackup: null,
    lastFullBackupAt: null,
    archive: { ...facts.archive, lastArchivedAt: null },
  };
  expect(decode(empty)).toEqual(empty);
});

test("a negative lag, a negative failure count and a fractional lag refuse the report @005-database-backup-reliability @FR-009", () => {
  for (const archive of [
    { ...facts.archive, lagSeconds: -1 },
    { ...facts.archive, failedSinceLastSuccess: -3 },
    { ...facts.archive, lagSeconds: 1.5 },
  ])
    expect(() => decode({ ...facts, archive })).toThrow();
});

test("a time that is not UTC refuses the report, in every field that holds one @005-database-backup-reliability @FR-009", () => {
  const bad = [
    "2026-11-30T17:00:12+03:00",
    "2026-11-30 17:00:12Z",
    "2026-11-30T17:00:12",
    "yesterday",
  ];
  for (const time of bad) {
    expect(() => decode({ ...facts, lastBackup: { type: "full", finishedAt: time } })).toThrow();
    expect(() =>
      decode({ ...facts, archive: { ...facts.archive, lastArchivedAt: time } }),
    ).toThrow();
    expect(() => decode({ ...facts, walDroppedAt: time })).toThrow();
    expect(() => decode({ ...facts, lastFullBackupAt: time })).toThrow();
  }
});

test("a backup type outside full, diff and incr, a missing field and a wrong type refuse the report @005-database-backup-reliability @FR-009", () => {
  expect(() =>
    decode({ ...facts, lastBackup: { type: "snapshot", finishedAt: "2026-11-30T17:00:12Z" } }),
  ).toThrow();
  const { databaseId: _omitted, ...withoutId } = facts;
  expect(() => decode(withoutId)).toThrow();
  expect(() =>
    decode({ ...facts, archive: { ...facts.archive, failedSinceLastSuccess: "2" } }),
  ).toThrow();
});

test("an unknown field is dropped, never kept, so a newer agent does not break an older panel @005-database-backup-reliability @FR-009", () => {
  const decoded = decode({ ...facts, futureField: "x" }) as Record<string, unknown>;
  expect("futureField" in decoded).toBe(false);
});

test("a call carries at most 100 reports @005-database-backup-reliability @FR-009", () => {
  expect(decodePayload({ facts: Array.from({ length: 100 }, () => facts) }).facts).toHaveLength(
    100,
  );
  expect(() => decodePayload({ facts: Array.from({ length: 101 }, () => facts) })).toThrow();
});

test("the group serves agent.backupFacts, a group of its own like the metrics @005-database-backup-reliability @FR-009", () => {
  expect([...AgentBackupFactsRpc.requests.keys()]).toEqual(["agent.backupFacts"]);
});

test("db.backupFacts is a local query with no argument, and the panel cannot send it @005-database-backup-reliability @FR-008", () => {
  const decodeQuery = Schema.decodeUnknownSync(ExecQuery);
  expect(decodeQuery({ op: "db.backupFacts" })).toEqual({ op: "db.backupFacts" });
  // It answers with data, like replica.stats, so it is a query: the sync stream decodes AgentOperation only, and a query is
  // reachable from agent-net alone.
  expect(Schema.is(AgentOperation)({ op: "db.backupFacts" })).toBe(false);
  expect(QUERY_NAMES).toContain("db.backupFacts");
});

test("the exec reply carries the facts of every database it could read and the cause for each it could not @005-database-backup-reliability @FR-008", () => {
  const decodeReply = Schema.decodeUnknownSync(ExecReply);
  const unreadable = {
    databaseId: "22222222-3333-4444-8555-666666666666",
    cause: "stanza main is missing",
  };
  const reply = {
    ok: true as const,
    op: "db.backupFacts" as const,
    facts: [facts],
    unreadable: [unreadable],
  };
  expect(decodeReply(reply)).toEqual(reply);
  expect(decodeReply({ ...reply, facts: [], unreadable: [] })).toEqual({
    ...reply,
    facts: [],
    unreadable: [],
  });
  expect(() => decodeReply({ ok: true, op: "db.backupFacts" })).toThrow();
  // The reply is pushed to the panel in one call, so it holds at most what one call holds.
  expect(() =>
    decodeReply({ ...reply, facts: Array.from({ length: 101 }, () => facts) }),
  ).toThrow();
});
