// A replica's log lines, read in agent-exec, per ADR-034. The replica is a rootful Quadlet unit, so its container is root's and
// agent-net has no privilege to read it: agent-exec runs `podman logs` and returns the lines over the exec socket. Both
// streams come back, as `podman logs` prints them: a crash message on the container's stderr is part of the log. The
// lines are redacted by the CommandRunner before they are parsed here.

import type { AgentLogLine, ReplicaLogsQuery } from "@scalia/contracts";
import { Effect } from "effect";
import { CommandRunner } from "@/exec/command";

// A line is cut to this length: AgentLogLine accepts at most 4096 characters, and one long line must not refuse a whole
// poll. The time is cut to 38 characters, which is longer than any RFC 3339 time podman prints.
export const LOG_LINE_MAX = 4096;
const STAMPED = /^(\d{4}-\d{2}-\d{2}T\S{1,38})(?: (.*))?$/;

// Pure: podman's `--timestamps` output, one entry per line, in order. A line without a time continues the entry before it
// (a message that spans lines); a line before any time is not a log entry and is dropped.
export const parseLogLines = (text: string): ReadonlyArray<AgentLogLine> => {
  const entries: { at: string; line: string }[] = [];
  // The reply of podman ends with a newline; splitting it would add an empty continuation to the last line.
  for (const raw of text.replace(/\n$/, "").split("\n")) {
    const stamped = raw.match(STAMPED);
    const previous = entries[entries.length - 1];
    if (stamped)
      entries.push({ at: stamped[1] ?? "", line: (stamped[2] ?? "").slice(0, LOG_LINE_MAX) });
    else if (previous !== undefined)
      previous.line = `${previous.line}\n${raw}`.slice(0, LOG_LINE_MAX);
  }
  return entries;
};

// The failure of a read: the cause and the fix, both already redacted by the CommandRunner.
export type ReplicaLogsRefusal = { readonly cause: string; readonly fix: string };

// The lines of one replica's container: the newest `limit`, after `since` when the caller holds a cursor. The container is
// named after its replica (quadlet.ts ContainerName), so the replica id is the container name. The argv is podman's
// `logs --timestamps --tail N --since T <container>`. Which of --tail and --since applies first is not checked here (podman is
// not installed on the machine this was written on): the follower (logs/follow.ts) reads again while a read is full and counts a
// gap when the reply does not reach its cursor, and both are right for either order.
export const readReplicaLogs = (
  query: ReplicaLogsQuery,
): Effect.Effect<ReadonlyArray<AgentLogLine>, ReplicaLogsRefusal, CommandRunner> =>
  Effect.gen(function* () {
    const runner = yield* CommandRunner;
    const since = query.since === undefined ? [] : ["--since", query.since];
    const result = yield* runner.run([
      "podman",
      "logs",
      "--timestamps",
      "--tail",
      String(query.limit),
      ...since,
      query.replicaId,
    ]);
    if (result.exitCode !== 0)
      return yield* Effect.fail({
        cause: `podman logs ${query.replicaId} exited ${result.exitCode}: ${result.output.slice(0, 1000)}`,
        fix: "check that the replica's container exists on this VM (podman ps -a --filter name=<replica>)",
      });
    return parseLogLines(result.output);
  });
