// The metrics push (ADR-034, T079): every METRICS_INTERVAL the agent reads the counters of each replica it runs through the
// exec socket (replica.stats) and sends them to the panel with agent.metrics, on a connection of its own like the logs. A
// replica whose counters cannot be read is skipped for that round with a warning; the others still go. Samples are not kept:
// a round that cannot be sent is lost, and the chart shows a gap (counters are cumulative, so rates recover on the next round).
import { type AgentMetricSample, AgentMetricsRpc } from "@scalia/contracts";
import { Data, Duration, Effect, type Schedule } from "effect";
import { RpcClient } from "effect/rpc";
import type { ExecLinkService } from "@/net/exec-link";
import type { LinkTls } from "@/net/identity";
import { clientLayer, RECONNECT } from "@/net/sync";
import { message } from "@/reconcile/types";

export const METRICS_INTERVAL = Duration.seconds(15);

export class MetricsPushError extends Data.TaggedError("MetricsPushError")<{
  readonly cause: string;
  readonly fix: string;
}> {}

// One round: the counters of every replica the exec socket lists, stamped with `now`. A replica that cannot be read is
// reported through `say` and left out of the round.
export const collectRound = (
  link: Pick<ExecLinkService, "replicas" | "replicaStats">,
  now: number,
  say: (text: string) => Effect.Effect<void>,
): Effect.Effect<ReadonlyArray<AgentMetricSample>> =>
  Effect.gen(function* () {
    const replicas = yield* link
      .replicas()
      .pipe(
        Effect.catch((error) =>
          say(`metrics: the replica list could not be read: ${error.cause}`).pipe(Effect.as([])),
        ),
      );
    const samples = yield* Effect.forEach(
      replicas,
      (replica) =>
        link.replicaStats(replica.id).pipe(
          Effect.map(
            (stats): ReadonlyArray<AgentMetricSample> => [
              { replicaId: replica.id, at: now, ...stats },
            ],
          ),
          Effect.catch((error) =>
            say(`metrics: replica ${replica.id} skipped this round: ${error.cause}`).pipe(
              Effect.as([]),
            ),
          ),
        ),
      { concurrency: 4 },
    );
    return samples.flat();
  });

const session = (
  link: Pick<ExecLinkService, "replicas" | "replicaStats">,
  url: string,
  tls: LinkTls | undefined,
  say: (text: string) => Effect.Effect<void>,
  interval: Duration.Input,
): Effect.Effect<never, MetricsPushError> =>
  Effect.scoped(
    Effect.gen(function* () {
      const client = yield* RpcClient.make(AgentMetricsRpc);
      const round = Effect.gen(function* () {
        const samples = yield* collectRound(link, Date.now(), say);
        if (samples.length === 0) return;
        yield* client["agent.metrics"]({ samples: samples.slice(0, 500) }).pipe(
          Effect.mapError(
            (error) =>
              new MetricsPushError({
                cause: `metrics push failed: ${message(error)}`,
                fix: "check that the panel accepts the agent link; the push reconnects and the next round is sent",
              }),
          ),
        );
      });
      return yield* Effect.forever(round.pipe(Effect.andThen(Effect.sleep(interval))));
    }),
  ).pipe(Effect.provide(clientLayer(url, tls)));

// Sends a round of counters every interval for as long as the process runs; a lost connection is retried with `retry`.
export const runMetricsPush = (options: {
  readonly link: Pick<ExecLinkService, "replicas" | "replicaStats">;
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
    options.interval ?? METRICS_INTERVAL,
  ).pipe(
    Effect.tapError((error) =>
      options.say(
        `metrics push stopped: ${error.cause}. Fix: ${error.fix}. Retrying with backoff.`,
      ),
    ),
    Effect.retry({ schedule: options.retry ?? RECONNECT }),
    Effect.orDie,
  );
