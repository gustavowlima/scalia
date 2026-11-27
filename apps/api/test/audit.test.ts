import { expect, test } from "bun:test";
import type { AuditFields, DrainContext } from "evlog";
import { buildAuditFields, mockAudit } from "evlog";
import { apiTokenRevoke, memberRemove } from "@/audit/actions";
import { createAuditDrain, createInMemoryChainState } from "@/audit/pipeline";
import type { AuditActorRef, AuditTargetRef } from "@/audit/record";
import { AuditRefusedError, recordDenial, recordSuccess } from "@/audit/record";

const actor: AuditActorRef = { type: "user", id: "usr_42" };
const target: AuditTargetRef = { type: "member", id: "mem_7" };

const eventFor = (n: number): DrainContext => ({
  event: {
    timestamp: `2026-11-27T12:00:0${n}Z`,
    level: "info",
    service: "scalia-api",
    environment: "test",
    audit: buildAuditFields({
      action: "domain.add",
      actor,
      target: { type: "domain", id: `dom_${n}` },
    }),
  },
});

const auditOf = (ctx: DrainContext): AuditFields => {
  if (!ctx.event.audit) throw new Error("drain received a record without an audit field");
  return ctx.event.audit;
};

// evlog exposes no verifier, so the link is checked by equality: record N+1 must point at the hash of record N.
const linkBreakAt = (records: ReadonlyArray<DrainContext>): number => {
  let previous: AuditFields | undefined;
  for (const [index, record] of records.entries()) {
    const current = auditOf(record);
    if (previous && current.prevHash !== previous.hash) return index;
    previous = current;
  }
  return -1;
};

const runChain = async (): Promise<Array<DrainContext>> => {
  const sunk: Array<DrainContext> = [];
  const drain = createAuditDrain(async (ctx) => {
    sunk.push(ctx);
  }, createInMemoryChainState());
  for (const n of [1, 2, 3]) await drain(eventFor(n));
  return sunk;
};

const nth = (records: ReadonlyArray<DrainContext>, index: number): DrainContext => {
  const record = records[index];
  if (!record) throw new Error(`fixture has no record at index ${index}`);
  return record;
};

const refusalOf = (fn: () => void): unknown => {
  try {
    fn();
  } catch (error) {
    return error;
  }
  return undefined;
};

test("a denied action records outcome denied with its reason", () => {
  const captured = mockAudit();
  try {
    recordDenial(memberRemove, { actor, target }, "role viewer cannot remove members");
    expect(captured.events).toHaveLength(1);
    const denied = captured.assertAudit({ action: "member.remove", outcome: "denied" });
    expect(denied.reason).toBe("role viewer cannot remove members");
  } finally {
    captured.restore();
  }
});

test("a successful action records outcome success", () => {
  const captured = mockAudit();
  try {
    recordSuccess(apiTokenRevoke, { actor, target: { type: "apiToken", id: "tok_9" } });
    captured.assertAudit({
      action: "apiToken.revoke",
      outcome: "success",
      target: { type: "apiToken", id: "tok_9" },
    });
    expect(captured.events[0]?.reason).toBeUndefined();
  } finally {
    captured.restore();
  }
});

test("a token passed as a target id is refused and nothing is recorded", () => {
  const captured = mockAudit();
  const token = "Zk3VbN9qLx2RtP8wYc4HmJ6sFd1GaE5uKo7iQr0TvWyXbN8e";
  try {
    const raw = refusalOf(() =>
      recordSuccess(apiTokenRevoke, { actor, target: { type: "apiToken", id: token } }),
    );
    const bearer = refusalOf(() =>
      recordSuccess(apiTokenRevoke, { actor, target: { type: "apiToken", id: `Bearer ${token}` } }),
    );
    expect(raw).toBeInstanceOf(AuditRefusedError);
    expect(bearer).toBeInstanceOf(AuditRefusedError);
    expect(String(raw)).not.toContain(token);
    expect(captured.events).toHaveLength(0);
  } finally {
    captured.restore();
  }
});

test("a uuid resource id is not mistaken for a credential", () => {
  const captured = mockAudit();
  try {
    recordSuccess(apiTokenRevoke, {
      actor,
      target: { type: "apiToken", id: "3f2c8e1a-9b7d-4c6e-8f10-2a5b6c7d8e9f" },
    });
    expect(captured.events).toHaveLength(1);
  } finally {
    captured.restore();
  }
});

test("the hash chain links consecutive records over three records", async () => {
  const sunk = await runChain();
  expect(sunk).toHaveLength(3);
  expect(auditOf(nth(sunk, 0)).prevHash).toBeUndefined();
  expect(auditOf(nth(sunk, 0)).hash).toBeDefined();
  expect(linkBreakAt(sunk)).toBe(-1);
});

test("a tampered hash breaks the link at the next record", async () => {
  const sunk = await runChain();
  const first = nth(sunk, 0);
  first.event.audit = { ...auditOf(first), hash: "0".repeat(64) };
  expect(linkBreakAt(sunk)).toBe(1);
});
