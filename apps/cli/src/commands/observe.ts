import { Console, Effect, Option, Stream } from "effect";
import { Command, Flag } from "effect/cli";
import { PanelService } from "@/client";
import { emit, runCommand } from "@/commands/output";

// With --json, logs print one JSON object per line (NDJSON): a stream cannot be one object.
export const logs = Command.make(
  "logs",
  {
    service: Flag.String("service").pipe(Flag.withDescription("Service name")),
    follow: Flag.Boolean("follow").pipe(
      Flag.withAlias("f"),
      Flag.withDescription("Keep streaming new lines"),
      Flag.withDefault(false),
    ),
    release: Flag.optional(Flag.Int("release").pipe(Flag.withDescription("Only this release"))),
    replica: Flag.optional(
      Flag.String("replica").pipe(Flag.withDescription("Only this replica id")),
    ),
  },
  ({ service, follow, release, replica }) =>
    runCommand("logs", (json) =>
      Effect.gen(function* () {
        const client = yield* PanelService;
        const lines = client.streamLogs({
          service,
          follow,
          ...(Option.isSome(release) ? { release: release.value } : {}),
          ...(Option.isSome(replica) ? { replica: replica.value } : {}),
        });
        yield* Stream.runForEach(lines, (line) =>
          json ? Console.log(JSON.stringify({ line })) : Console.log(line),
        );
      }),
    ),
).pipe(Command.withDescription("Show or follow a service's logs."));

export const metrics = Command.make(
  "metrics",
  { service: Flag.String("service").pipe(Flag.withDescription("Service name")) },
  ({ service }) =>
    runCommand("metrics", (json) =>
      Effect.gen(function* () {
        const client = yield* PanelService;
        const values = yield* client.metrics({ service });
        yield* emit(
          json,
          "metrics",
          { metrics: values },
          values.length === 0
            ? [`No metrics for ${service} yet.`]
            : values.map((m) => `${m.name}: ${m.value} ${m.unit}`),
        );
      }),
    ),
).pipe(Command.withDescription("Show a service's current metrics."));
