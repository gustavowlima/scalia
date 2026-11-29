import { expect, test } from "bun:test";
import { ValidationError } from "@scalia/contracts";
import type { DrainContext } from "evlog";
import { buildAuditFields } from "evlog";
import { createAuditDrain, createInMemoryChainState } from "@/audit/pipeline";
import { exportAuditTrail, queryAuditTrail } from "@/audit/query";

// A real chain written through the pipeline, so the hashes are the ones production writes.
const chain = async (): Promise<Array<DrainContext>> => {
  const sunk: Array<DrainContext> = [];
  const drain = createAuditDrain(async (ctx) => {
    sunk.push(ctx);
  }, createInMemoryChainState());
  const events: Array<{
    timestamp: string;
    action: string;
    actor: string;
    outcome: "success" | "denied";
  }> = [
    {
      timestamp: "2026-11-27T10:00:00Z",
      action: "member.remove",
      actor: "usr_1",
      outcome: "success",
    },
    {
      timestamp: "2026-11-27T11:00:00Z",
      action: "apiToken.revoke",
      actor: "usr_2",
      outcome: "denied",
    },
    {
      timestamp: "2026-11-27T12:00:00Z",
      action: "member.remove",
      actor: "usr_2",
      outcome: "success",
    },
    {
      timestamp: "2026-11-27T13:00:00Z",
      action: "apiToken.revoke",
      actor: "usr_1",
      outcome: "success",
    },
  ];
  for (const [n, event] of events.entries()) {
    await drain({
      event: {
        timestamp: event.timestamp,
        level: "info",
        service: "scalia-api",
        environment: "test",
        audit: buildAuditFields({
          action: event.action,
          actor: { type: "user", id: event.actor },
          target: { type: "member", id: `mem_${n}` },
          outcome: event.outcome,
        }),
      },
    });
  }
  return sunk;
};

const EXPORT_RANGE = { from: "2026-11-27T00:00:00Z", to: "2026-11-27T23:59:59Z" };

test("query returns matching records in chain order and honours the limit", async () => {
  const records = await chain();
  expect(queryAuditTrail({ records }).length).toBe(4);
  const firstTwo = queryAuditTrail({ records, limit: 2 });
  expect(firstTwo.map((r) => r.event.timestamp)).toEqual([
    "2026-11-27T10:00:00Z",
    "2026-11-27T11:00:00Z",
  ]);
  expect(queryAuditTrail({ records, filters: { actor: "usr_2" } }).length).toBe(2);
  expect(queryAuditTrail({ records, filters: { outcome: "denied" } }).length).toBe(1);
  expect(
    queryAuditTrail({
      records,
      filters: { action: "member.remove", from: "2026-11-27T11:30:00Z" },
    }).map((r) => r.event.timestamp),
  ).toEqual(["2026-11-27T12:00:00Z"]);
});

test("query refuses a limit above 500 and a limit below 1", async () => {
  const records = await chain();
  expect(() => queryAuditTrail({ records, limit: 501 })).toThrow(ValidationError);
  expect(() => queryAuditTrail({ records, limit: 0 })).toThrow(ValidationError);
  expect(queryAuditTrail({ records, limit: 500 }).length).toBe(4);
});

test("export of an intact chain verifies and writes one JSON event per line", async () => {
  const records = await chain();
  const exported = await exportAuditTrail(records, EXPORT_RANGE);
  expect(exported.verification).toEqual({ ok: true, checked: 4 });
  expect(exported.lines.length).toBe(4);
  expect(JSON.parse(exported.lines[0] ?? "{}").audit.hash).toBe(records[0]?.event.audit?.hash);
});

test("export reports the index of a record whose content was tampered with", async () => {
  const records = await chain();
  const tampered = records.map((record, index) =>
    index === 1 ? { event: { ...record.event, environment: "forged" } } : record,
  );
  const exported = await exportAuditTrail(tampered, EXPORT_RANGE);
  expect(exported.verification.ok).toBe(false);
  if (!exported.verification.ok) expect(exported.verification.index).toBe(1);
});

test("export reports the index of a record whose prevHash link was broken", async () => {
  const records = await chain();
  const tampered = records.map((record, index) =>
    index === 2 && record.event.audit
      ? { event: { ...record.event, audit: { ...record.event.audit, prevHash: "0".repeat(64) } } }
      : record,
  );
  const exported = await exportAuditTrail(tampered, EXPORT_RANGE);
  expect(exported.verification.ok).toBe(false);
  if (!exported.verification.ok) expect(exported.verification.index).toBe(2);
});

test("export refuses a range that ends before it starts", async () => {
  const records = await chain();
  await expect(
    exportAuditTrail(records, { from: "2026-11-27T12:00:00Z", to: "2026-11-27T10:00:00Z" }),
  ).rejects.toThrow(ValidationError);
});

// Bug activity-person-filter: audit.page lists the actor as "type:id" (toAuditEvent), and the web sends that value back
// as the person filter. The filter must match it, as the resource filter matches "type:id".
test("the person filter matches the actor as audit.page lists it, type:id @002-web @FR-032", async () => {
  const records = await chain();
  expect(queryAuditTrail({ records, filters: { actor: "user:usr_2" } }).length).toBe(2);
  expect(queryAuditTrail({ records, filters: { actor: "service:usr_2" } }).length).toBe(0);
});
