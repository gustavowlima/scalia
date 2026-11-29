// The log followers (ADR-034): one per running replica. A follower reads the replica's newest lines through the exec socket
// (agent-exec runs `podman logs`, see logs/podman.ts) and appends them to the replica's window. Polling and not a stream: the
// exec socket answers one request with one reply. The replica list decides who has a follower: a follower is started for a new
// replica and stopped when its replica leaves the list.
//
// Redaction: the lines come back from agent-exec, whose CommandRunner redacts every output with the exact values it knows and
// with the token shapes (exec/command.ts). The follower does not redact again: agent-net never learns the secret values, so a
// second pass here could only cover token shapes that agent-exec already covers. agent-exec refuses replica.logs until it has
// restored its secrets after a start (until then its redactor does not know the values), and the follower retries that refusal.

import type { AgentLogLine } from "@scalia/contracts";
import { type Duration, Effect, Fiber, Ref, type Schedule } from "effect";
import { LogWindows } from "@/logs/window";
import type { ExecLinkService } from "@/net/exec-link";
import type { LogLevel } from "@/net/handlers";

// The lines one read asks for: the exec contract's maximum (packages/contracts agent-exec.ts, ReplicaLogsQuery). A read that
// comes back full may have more lines behind it, so the follower reads again at once; a read with fewer lines means it caught up.
export const LOG_READ_LINES = 1000;

// Where a follower has read to: the time of the last line it took, and how many lines carry that time already taken.
export type LogCursor = { readonly at: string; readonly seen: number };

export type TakenReply = {
  readonly fresh: ReadonlyArray<AgentLogLine>;
  readonly cursor: LogCursor | undefined;
  // True when the reply is full and does not reach the cursor's line: the reply is the newest `limit` lines after the cursor,
  // so lines between the cursor and the reply's oldest line were not read. podman prints the same text for the same instant,
  // so a first line with another time text is a line after the cursor. With exactly `limit` new lines this is reported too,
  // which is a false alarm (the exec query has no `until`, so the count cannot be checked).
  readonly gap: boolean;
};

// Pure: the lines of a reply the follower has not taken yet, the cursor for the next read, and whether a gap was seen.
// `podman logs --since` includes the given time, so the first `seen` lines stamped with the cursor's time are the ones already taken.
export const takeFresh = (
  cursor: LogCursor | undefined,
  reply: ReadonlyArray<AgentLogLine>,
  limit: number = LOG_READ_LINES,
): TakenReply => {
  let skip = cursor?.seen ?? 0;
  const fresh: AgentLogLine[] = [];
  for (const entry of reply) {
    if (cursor !== undefined && skip > 0 && entry.at === cursor.at) {
      skip -= 1;
      continue;
    }
    fresh.push(entry);
  }
  const first = reply[0];
  const gap =
    cursor !== undefined && reply.length >= limit && first !== undefined && first.at !== cursor.at;
  const last = reply[reply.length - 1];
  if (last === undefined) return { fresh, cursor, gap };
  return {
    fresh,
    cursor: { at: last.at, seen: reply.filter((e) => e.at === last.at).length },
    gap,
  };
};

export type FollowOptions = {
  readonly link: Pick<ExecLinkService, "replicaLogs" | "replicas">;
  // The wait between two catch-up runs of one replica. ponytail: one podman process per replica per interval through the exec
  // socket; a `podman logs --follow` stream is the upgrade path once the socket can stream.
  readonly interval: Duration.Input;
  // The wait after a failed read, before the next one (a Schedule: the caller decides the backoff). A refusal of replica.logs
  // (agent-exec has not restored its secrets yet) is a failed read too, so it is retried here.
  readonly retry: Schedule.Schedule<unknown, unknown>;
  // How often the replica list is read to start and stop followers.
  readonly tick: Duration.Input;
  readonly say: (level: LogLevel, text: string) => Effect.Effect<void>;
};

// Follows one replica until it is interrupted. A failed read is reported and retried with the schedule; the cursor is kept
// across the retries, so a read that failed takes nothing twice and loses nothing the exec socket still holds. A full read
// is followed at once by the next one (catch-up); a short read waits for the interval. Redaction: see the header.
export const followReplica = (
  replicaId: string,
  options: FollowOptions,
): Effect.Effect<never, never, LogWindows> =>
  Effect.gen(function* () {
    const windows = yield* LogWindows;
    const cursor = yield* Ref.make<LogCursor | undefined>(undefined);
    // One read. Returns whether the reply was full and brought new lines, so the caller reads again at once.
    const readOnce: Effect.Effect<boolean, { readonly cause: string; readonly fix: string }> =
      Effect.gen(function* () {
        const current = yield* Ref.get(cursor);
        const reply = yield* options.link.replicaLogs({
          replicaId,
          limit: LOG_READ_LINES,
          ...(current === undefined ? {} : { since: current.at }),
        });
        const taken = takeFresh(current, reply, LOG_READ_LINES);
        if (taken.gap) {
          // The lines between the two reads are not in the reply, so their number is unknown: the window gets a flag, not a count.
          yield* windows.missed(replicaId);
          yield* options.say(
            "warn",
            `log lines of ${replicaId} may be missing: the replica logged more than ${LOG_READ_LINES} lines between two reads. Some lines were missed; their exact number is unknown.`,
          );
        }
        yield* windows.append(replicaId, taken.fresh);
        yield* Ref.set(cursor, taken.cursor);
        // A full reply with new lines may have more behind it. A full reply of lines already taken does not: the loop would not end.
        return reply.length >= LOG_READ_LINES && taken.fresh.length > 0;
      });
    const catchUp: Effect.Effect<void, { readonly cause: string; readonly fix: string }> =
      readOnce.pipe(Effect.flatMap((more) => (more ? catchUp : Effect.void)));
    return yield* catchUp.pipe(
      Effect.tapError((error) =>
        options.say(
          "warn",
          `log read of ${replicaId} failed: ${error.cause}. Fix: ${error.fix}. Retrying with backoff.`,
        ),
      ),
      Effect.retry({ schedule: options.retry }),
      Effect.andThen(Effect.sleep(options.interval)),
      Effect.forever,
      // The schedule never ends, so the failure cannot escape; orDie records that in the type (as main.ts supervise does).
      Effect.orDie,
    );
  });

// Starts a follower for every replica in the list and stops the follower of a replica that left it. A replica list that
// cannot be read keeps the followers as they are: a failed list is reported and read again on the next tick.
export const followReplicas = (options: FollowOptions): Effect.Effect<never, never, LogWindows> =>
  Effect.gen(function* () {
    const windows = yield* LogWindows;
    const running = yield* Ref.make(new Map<string, Fiber.Fiber<never, never>>());
    const listed = Effect.map(options.link.replicas(), (replicas) =>
      replicas.map((replica) => replica.id),
    ).pipe(
      Effect.catch((error) =>
        options
          .say(
            "warn",
            `could not list the replicas for their logs: ${error.cause}. Fix: ${error.fix}`,
          )
          .pipe(Effect.as(undefined)),
      ),
    );
    const tickOnce = Effect.gen(function* () {
      const ids = yield* listed;
      if (ids !== undefined) {
        const wanted = new Set(ids);
        const current = yield* Ref.get(running);
        const next = new Map<string, Fiber.Fiber<never, never>>();
        for (const [id, fiber] of current) if (!wanted.has(id)) yield* Fiber.interrupt(fiber);
        for (const id of wanted)
          next.set(id, current.get(id) ?? (yield* Effect.forkChild(followReplica(id, options))));
        yield* Ref.set(running, next);
        // A window whose replica left the list is dropped once the panel holds all its lines.
        for (const id of yield* windows.replicas()) if (!wanted.has(id)) yield* windows.release(id);
      }
      yield* Effect.sleep(options.tick);
    });
    return yield* Effect.forever(tickOnce);
  });
