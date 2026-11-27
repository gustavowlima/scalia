import { expect, test } from "bun:test";
import type { DrainContext } from "evlog";
import { buildAuditFields } from "evlog";
import { createAuditDrain, createInMemoryChainState } from "@/audit/pipeline";
import { createInMemoryStore } from "@/rpc/store";
import { auditSinkFor } from "@/server";

// Regression: the sink wrote the contract rows (store.audit) but never the hashed records (store.auditChain),
// so audit.query and audit.export read an empty chain.
const eventFor = (n: number): DrainContext => ({
  event: {
    timestamp: `2026-11-27T12:00:0${n}Z`,
    level: "info",
    service: "scalia-api",
    environment: "test",
    audit: buildAuditFields({
      action: "project.create",
      actor: { type: "user", id: "usr_owner" },
      target: { type: "project", id: `prj_${n}` },
      outcome: "success",
    }),
  },
});

test("the audit sink keeps each record in the chain and in the trail rows", async () => {
  const store = createInMemoryStore();
  const drain = createAuditDrain(auditSinkFor(store), createInMemoryChainState());
  await drain(eventFor(1));
  await drain(eventFor(2));

  const chain = await store.auditChain.list();
  expect(chain.length).toBe(2);
  expect(chain[1]?.event.audit?.prevHash).toBe(chain[0]?.event.audit?.hash);
  expect((await store.audit.list()).length).toBe(2);
});
