// The log push (ADR-034, 002-web FR-023): the agent sends each replica's unacknowledged window lines to the panel with
// agent.logs. It runs over its own connection to the panel's agent route, beside the sync stream, so a long log burst never
// delays a desired state, and a log failure never ends the sync. A batch goes out when it is full (LOG_BATCH_LINES) or when
// its oldest line has waited LOG_BATCH_WAIT, whichever comes first. The window keeps a line until the panel acknowledges it.

import { AgentLogsRpc } from "@scalia/contracts";
import { Data, Duration, Effect, type Schedule } from "effect";
import { RpcClient } from "effect/rpc";
import { LogWindows, type WindowLine } from "@/logs/window";
import type { LinkTls } from "@/net/identity";
import { clientLayer, RECONNECT } from "@/net/sync";
import { message } from "@/reconcile/types";

// The panel accepts at most 500 lines in one call (contracts agent.ts); a batch is far below that.
export const LOG_BATCH_LINES = 100;
export const LOG_BATCH_WAIT = Duration.seconds(1);
// How often the window is looked at for a batch that is due.
export const LOG_PUSH_TICK = Duration.millis(100);

// A failed push of the link: the cause and the fix. The session reconnects after it.
export class LogPushError extends Data.TaggedError("LogPushError")<{
  readonly cause: string;
  readonly fix: string;
}> {}

// Pure: the batch due now. Full batches go at once; a short batch waits until its oldest line is LOG_BATCH_WAIT old.
export const dueBatch = (
  pending: ReadonlyArray<WindowLine>,
  now: number,
): ReadonlyArray<WindowLine> => {
  const oldest = pending[0];
  if (oldest === undefined) return [];
  if (pending.length >= LOG_BATCH_LINES || now - oldest.readAt >= Duration.toMillis(LOG_BATCH_WAIT))
    return pending.slice(0, LOG_BATCH_LINES);
  return [];
};

// One pass over the windows: every due batch of each replica goes to `send` (in sequence order), and the window is acknowledged
// up to each batch's last line once `send` succeeds. `dropped` is the lost-line count the batch carries (LogWindows.unreported,
// read before the send) and `missed` says lines were lost in a way that cannot be counted (LogWindows.unreportedMissed): the
// panel shows them as a marker before the batch. A pass sends all the batches that are due, not one per
// replica: at the sustained rate of 1,000 lines a second (LOG_PUSH_TICK, LOG_BATCH_LINES) one batch per pass leaves no headroom,
// and the window cuts the backlog (tests/integration/logs-load.test.ts). A failed send stops the pass with its error; the lines
// and the lost count stay in the window.
export const flushDue = <E>(
  now: number,
  send: (
    replicaId: string,
    batch: ReadonlyArray<WindowLine>,
    dropped: number,
    missed: boolean,
  ) => Effect.Effect<void, E>,
): Effect.Effect<void, E, LogWindows> =>
  Effect.gen(function* () {
    const windows = yield* LogWindows;
    for (const replicaId of yield* windows.replicas()) {
      for (;;) {
        const batch = dueBatch(yield* windows.pending(replicaId, LOG_BATCH_LINES), now);
        const last = batch[batch.length - 1];
        if (last === undefined) break;
        const dropped = yield* windows.unreported(replicaId);
        const missed = yield* windows.unreportedMissed(replicaId);
        yield* send(replicaId, batch, dropped, missed > 0);
        yield* windows.acknowledge(replicaId, last.seq, dropped, missed);
      }
    }
  });

// The panel's reply of a refusal (a replica not on this VM): the lines will never be accepted, so they are dropped with the
// reason logged, and the session goes on.
const refusedBy = (error: unknown): string | undefined => {
  if (typeof error !== "object" || error === null || !("_tag" in error)) return undefined;
  if (error._tag !== "AgentRefusal" || !("cause" in error) || typeof error.cause !== "string")
    return undefined;
  return error.cause;
};

// One connection to the panel's log RPC. It runs until the connection fails; runLogPush reconnects.
const session = (
  url: string,
  tls: LinkTls | undefined,
  say: (text: string) => Effect.Effect<void>,
  run: string,
): Effect.Effect<never, LogPushError, LogWindows> =>
  Effect.scoped(
    Effect.gen(function* () {
      const client = yield* RpcClient.make(AgentLogsRpc);
      // A new connection may be to a panel that restarted and lost its window: the whole window goes again, and the panel keeps
      // the lines it already holds once.
      yield* (yield* LogWindows).resend();
      const send = (
        replicaId: string,
        batch: ReadonlyArray<WindowLine>,
        dropped: number,
        missed: boolean,
      ) =>
        client["agent.logs"]({
          replicaId,
          fromSeq: batch[0]?.seq ?? 1,
          session: run,
          lines: batch.map((line) => ({ at: line.at, line: line.line })),
          // Sent only when there is something to report: a panel from before the fields ignores them.
          ...(dropped > 0 ? { dropped } : {}),
          ...(missed ? { missed } : {}),
        }).pipe(
          Effect.catch((error) => {
            const refusal = refusedBy(error);
            if (refusal !== undefined)
              return say(`log lines of ${replicaId} refused by the panel: ${refusal}. Dropped.`);
            return Effect.fail(
              new LogPushError({
                cause: `log push failed: ${message(error)}`,
                fix: "check that the panel accepts the agent link; the push reconnects and sends the unacknowledged lines again",
              }),
            );
          }),
        );
      // The clock is read on every pass: a value read once would make every pass look as old as the first.
      return yield* Effect.forever(
        Effect.suspend(() => flushDue(Date.now(), send)).pipe(
          Effect.andThen(Effect.sleep(LOG_PUSH_TICK)),
        ),
      );
    }),
  ).pipe(Effect.provide(clientLayer(url, tls)));

// Pushes the window's lines for as long as the process runs: a failed connection is retried with RECONNECT, and the lines
// the panel has not acknowledged are sent again on the next connection.
export const runLogPush = (options: {
  readonly url: string;
  readonly tls: LinkTls | undefined;
  readonly say: (text: string) => Effect.Effect<void>;
  // The wait after a lost connection (a Schedule: the caller decides the backoff; main passes the sync's RECONNECT).
  readonly retry?: Schedule.Schedule<unknown, unknown>;
}): Effect.Effect<never, never, LogWindows> => {
  // One value for the run of the process, kept across reconnects: the panel tells a resent window from a restarted agent by it.
  const run = crypto.randomUUID();
  return session(options.url, options.tls, options.say, run).pipe(
    Effect.tapError((error) =>
      options.say(`log push stopped: ${error.cause}. Fix: ${error.fix}. Retrying with backoff.`),
    ),
    Effect.retry({ schedule: options.retry ?? RECONNECT }),
    Effect.orDie,
  );
};
