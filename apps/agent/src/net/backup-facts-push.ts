// The backup facts push (spec 005-database-backup-reliability, FR-008): every BACKUP_FACTS_INTERVAL agent-net asks agent-exec for the
// facts of every managed database on this VM (db.backupFacts) and sends them to the panel with agent.backupFacts, on a connection of
// its own like the metrics and the logs. A round agent-exec cannot answer is empty and said, never a failure: the next round tries
// again. A database agent-exec could not read is named with its cause and left out of that round, and the others still go. Nothing is
// kept: the panel's clock decides when reports stopped (FR-013), so a round that cannot be sent is not queued.
import { AgentBackupFactsRpc, type DatabaseBackupFacts } from "@scalia/contracts";
import { Data, Duration, Effect, type Schedule } from "effect";
import { RpcClient } from "effect/rpc";
import type { ExecLinkService } from "@/net/exec-link";
import type { LinkTls } from "@/net/identity";
import { clientLayer, RECONNECT } from "@/net/sync";
import { message } from "@/reconcile/types";

// One minute: the longest the spec allows between two reports (FR-008), and the panel judges them stale after three (FR-013).
export const BACKUP_FACTS_INTERVAL = Duration.minutes(1);

class BackupFactsPushError extends Data.TaggedError("BackupFactsPushError")<{
  readonly cause: string;
  readonly fix: string;
}> {}

// One round: the facts of every database agent-exec could read. Each one it could not read is said with its cause.
export const collectFactsRound = (
  link: Pick<ExecLinkService, "backupFacts">,
  say: (text: string) => Effect.Effect<void>,
): Effect.Effect<ReadonlyArray<DatabaseBackupFacts>> =>
  link.backupFacts().pipe(
    Effect.flatMap(({ facts, unreadable }) =>
      Effect.forEach(unreadable, (entry) =>
        say(`backup facts: database ${entry.databaseId} skipped this round: ${entry.cause}`),
      ).pipe(Effect.as(facts)),
    ),
    Effect.catch((error) =>
      say(`backup facts: the round could not be read: ${error.cause}`).pipe(
        Effect.as<ReadonlyArray<DatabaseBackupFacts>>([]),
      ),
    ),
  );

// The loop: a round, a send when the round has facts, a sleep of one interval, for as long as the process runs. The first round is at
// once. A failed send ends the loop with its error, so the caller reconnects.
export const pushRounds = <E>(options: {
  readonly round: Effect.Effect<ReadonlyArray<DatabaseBackupFacts>>;
  readonly send: (facts: ReadonlyArray<DatabaseBackupFacts>) => Effect.Effect<void, E>;
  readonly interval: Duration.Input;
}): Effect.Effect<never, E> =>
  Effect.forever(
    options.round.pipe(
      Effect.flatMap((facts) => (facts.length === 0 ? Effect.void : options.send(facts))),
      Effect.andThen(Effect.sleep(options.interval)),
    ),
  );

const session = (
  link: Pick<ExecLinkService, "backupFacts">,
  url: string,
  tls: LinkTls | undefined,
  say: (text: string) => Effect.Effect<void>,
  interval: Duration.Input,
): Effect.Effect<never, BackupFactsPushError> =>
  Effect.scoped(
    Effect.gen(function* () {
      const client = yield* RpcClient.make(AgentBackupFactsRpc);
      return yield* pushRounds({
        round: collectFactsRound(link, say),
        send: (facts) =>
          client["agent.backupFacts"]({ facts }).pipe(
            Effect.mapError(
              (error) =>
                new BackupFactsPushError({
                  cause: `backup facts push failed: ${message(error)}`,
                  fix: "check that the panel accepts the agent link; the push reconnects and the next round is sent",
                }),
            ),
          ),
        interval,
      });
    }),
  ).pipe(Effect.provide(clientLayer(url, tls)));

// Pushes the facts every interval for as long as the process runs; a lost connection is retried with `retry`.
export const runBackupFactsPush = (options: {
  readonly link: Pick<ExecLinkService, "backupFacts">;
  readonly url: string;
  readonly tls: LinkTls | undefined;
  readonly say: (text: string) => Effect.Effect<void>;
  readonly interval?: Duration.Input;
  readonly retry?: Schedule.Schedule<unknown, unknown>;
}): Effect.Effect<never> =>
  session(
    options.link,
    options.url,
    options.tls,
    options.say,
    options.interval ?? BACKUP_FACTS_INTERVAL,
  ).pipe(
    Effect.tapError((error) =>
      options.say(
        `backup facts push stopped: ${error.cause}. Fix: ${error.fix}. Retrying with backoff.`,
      ),
    ),
    Effect.retry({ schedule: options.retry ?? RECONNECT }),
    Effect.orDie,
  );
