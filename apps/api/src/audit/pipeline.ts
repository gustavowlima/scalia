import type { DrainContext, DrainFn, SignedChainState } from "evlog";
import { auditOnly, initLogger, signed } from "evlog";
import type { PipelineDrainFn } from "evlog/pipeline";
import { createDrainPipeline } from "evlog/pipeline";
import { tenantOf } from "@/audit/tenant";

// Receives each audit record (already carrying audit.prevHash and audit.hash) and persists it.
export type AuditSink = (ctx: DrainContext) => Promise<void>;

// Chain head persistence. The in-memory version below is for now; the Postgres store comes later.
export const createInMemoryChainState = (): SignedChainState => {
  let head: string | null = null;
  return {
    load: () => head,
    save: (hash) => {
      head = hash;
    },
  };
};

// Only events carrying an `audit` field reach the sink. `await: true` makes the write finish before the drain resolves.
// signed() advances the chain head before it writes, and it swallows sink errors. So the sink
// retries its own write a few times with backoff before giving up; a record that still cannot be
// written is a gap in the chain, which is recorded as a residual risk in specs/001-foundation-mvp/spike.md.
export const SINK_WRITE_ATTEMPTS = 3;

export const withWriteRetry =
  (sink: AuditSink, attempts = SINK_WRITE_ATTEMPTS): AuditSink =>
  async (batch) => {
    let lastError: unknown;
    for (let attempt = 1; attempt <= attempts; attempt++) {
      try {
        await sink(batch);
        return;
      } catch (error) {
        lastError = error;
        await Bun.sleep(50 * 2 ** (attempt - 1));
      }
    }
    throw lastError;
  };

// The chain hashes the event as stable JSON, and the store keeps it as JSON. A key holding undefined is hashed as
// "key":undefined but lost by the store, so the record read back would no longer verify. The event is therefore
// normalized to JSON before it is hashed: what is hashed is exactly what is stored and read back.
const jsonSafe = (ctx: DrainContext): DrainContext => ({
  event: JSON.parse(JSON.stringify(ctx.event)),
});

export const createAuditDrain = (sink: AuditSink, state: SignedChainState): DrainFn => {
  const chained = auditOnly(signed(withWriteRetry(sink), { strategy: "hash-chain", state }), {
    await: true,
  });
  return (ctx) => chained(ctx.event.audit === undefined ? ctx : jsonSafe(ctx));
};

// Each organization has its own hash chain, so its trail can be exported and verified alone. Records with no organization
// share one chain of their own, which no organization-scoped query reads.
// heads is the newest stored hash per organization (AuditStore.auditChain.heads). A drain created after a restart links its
// first record to that hash, so every chain goes on across restarts instead of starting over.
export const createTenantAuditDrain = (
  sink: AuditSink,
  heads: ReadonlyMap<string, string> = new Map(),
): DrainFn => {
  const known = new Map(heads);
  const drains = new Map<string, DrainFn>();
  return async (ctx) => {
    const tenant = tenantOf(ctx);
    let drain = drains.get(tenant);
    if (drain === undefined) {
      drain = createAuditDrain(sink, chainStateFor(known, tenant));
      drains.set(tenant, drain);
    }
    await drain(ctx);
  };
};

const chainStateFor = (known: Map<string, string>, tenant: string): SignedChainState => ({
  load: () => known.get(tenant) ?? null,
  save: (hash) => {
    known.set(tenant, hash);
  },
});

// Installs the audit drain as the global logger drain. Call flush() on the returned drain before the process exits, or buffered records are lost.
export const installAuditDrain = (
  sink: AuditSink,
  heads?: ReadonlyMap<string, string>,
): PipelineDrainFn<DrainContext> => {
  const tenantDrain = createTenantAuditDrain(sink, heads);
  // ponytail: batches are processed in order and a failed batch is not retried, because signed() has already advanced the chain head. Retrying would re-chain the same records.
  const drain = createDrainPipeline<DrainContext>({ retry: { maxAttempts: 1 } })(async (batch) => {
    for (const ctx of batch) await tenantDrain(ctx);
  });
  initLogger({ drain });
  return drain;
};
