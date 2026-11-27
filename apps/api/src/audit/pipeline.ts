import type { DrainContext, DrainFn, SignedChainState } from "evlog";
import { auditOnly, initLogger, signed } from "evlog";
import type { PipelineDrainFn } from "evlog/pipeline";
import { createDrainPipeline } from "evlog/pipeline";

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

export const createAuditDrain = (sink: AuditSink, state: SignedChainState): DrainFn =>
  auditOnly(signed(withWriteRetry(sink), { strategy: "hash-chain", state }), { await: true });

// Installs the audit drain as the global logger drain. Call flush() on the returned drain before the process exits, or buffered records are lost.
export const installAuditDrain = (
  sink: AuditSink,
  state: SignedChainState,
): PipelineDrainFn<DrainContext> => {
  const auditDrain = createAuditDrain(sink, state);
  // ponytail: batches are processed in order and a failed batch is not retried, because signed() has already advanced the chain head. Retrying would re-chain the same records.
  const drain = createDrainPipeline<DrainContext>({ retry: { maxAttempts: 1 } })(async (batch) => {
    for (const ctx of batch) await auditDrain(ctx);
  });
  initLogger({ drain });
  return drain;
};
