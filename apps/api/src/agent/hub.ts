// The panel's side of agent.sync (T028). Per VM it keeps the numbered events the agent has not acknowledged, wakes the
// stream that follows the VM when an event is published, and completes the Deferred of an operation when the agent
// reports its result. The state is in memory: a panel restart loses the queue, and the restore driver's durable
// workflow sends again. An event leaves the log only when the agent acknowledges it.

import type { AgentLogLine, SyncEvent } from "@scalia/contracts";
import { Context, Data, Deferred, Effect, Layer, Ref, Stream } from "effect";

export type OperationOutcome =
  | { readonly ok: true }
  | { readonly ok: false; readonly cause: string };

// The event body without its number: the hub numbers it when it is published.
export type PublishedEvent = SyncEvent["event"];

// The agent asked for an event the panel has already dropped (acknowledged). Resending is not possible.
export class CursorBehind extends Data.TaggedError("CursorBehind")<{
  readonly vmId: string;
  readonly fromSeq: number;
  readonly acknowledged: number;
}> {}

// The VM's certificate was revoked (vm.decommission): its stream ends and no event reaches it again.
export class VmRevoked extends Data.TaggedError("VmRevoked")<{
  readonly vmId: string;
}> {}

type Channel = {
  readonly log: ReadonlyArray<SyncEvent>;
  // Highest number the agent has acknowledged; events up to it are gone from the log.
  readonly acknowledged: number;
  readonly nextSeq: number;
  // Completed (and replaced) on every publish, so a waiting follower never misses one.
  readonly signal: Deferred.Deferred<void>;
};

const key = (vmId: string, operationId: string) => `${vmId}/${operationId}`;

// The newest lines each replica's agent has pushed (ADR-034, 002-web FR-023). Bounded and in memory only: nothing is
// written, so a restart empties every window and the agent refills it on its next push.
export const LOG_WINDOW_LINES = 1000;

// A line the panel holds for a replica: the panel's sequence number for it (per replica, from 1, kept across evictions and
// lost only when the panel restarts) and the agent's line. logs.tail's cursor is this sequence number.
export type StoredLogLine = AgentLogLine & { readonly seq: number };

// Where a read starts: after a time (logs.query's since), or after a sequence number (logs.tail's cursor). When both are
// given, the sequence number decides.
export type LogFrom = {
  readonly since?: string | undefined;
  readonly afterSeq?: number | undefined;
};

const isAfter = (line: StoredLogLine, from: LogFrom): boolean => {
  if (from.afterSeq !== undefined) return line.seq > from.afterSeq;
  return from.since === undefined || Date.parse(line.at) >= Date.parse(from.since);
};

export class AgentHub extends Context.Service<
  AgentHub,
  {
    readonly publish: (vmId: string, event: PublishedEvent) => Effect.Effect<number>;
    readonly ack: (vmId: string, seq: number) => Effect.Effect<void>;
    readonly follow: (
      vmId: string,
      fromSeq: number,
    ) => Stream.Stream<SyncEvent, CursorBehind | VmRevoked>;
    readonly revoke: (vmId: string) => Effect.Effect<void>;
    readonly isRevoked: (vmId: string) => Effect.Effect<boolean>;
    readonly expectOutcome: (
      vmId: string,
      operationId: string,
    ) => Effect.Effect<Deferred.Deferred<OperationOutcome>>;
    readonly complete: (
      vmId: string,
      operationId: string,
      outcome: OperationOutcome,
    ) => Effect.Effect<boolean>;
    // Appends pushed lines to the replica's window, numbering them on, and keeps the newest LOG_WINDOW_LINES.
    readonly pushLogs: (
      replicaId: string,
      lines: ReadonlyArray<AgentLogLine>,
    ) => Effect.Effect<void>;
    // The next agent line number the panel holds for a replica in an agent session, or undefined when it holds none of that session
    // (a restarted panel, or an agent that restarted). Kept across connections, so a window sent again is not stored twice.
    readonly takenLogs: (replicaId: string, session: string) => Effect.Effect<number | undefined>;
    readonly markLogsTaken: (
      replicaId: string,
      session: string,
      next: number,
    ) => Effect.Effect<void>;
    // The window's lines from `from`, oldest first.
    readonly readLogs: (
      replicaId: string,
      from: LogFrom,
    ) => Effect.Effect<ReadonlyArray<StoredLogLine>>;
  }
>()("api/AgentHub") {
  static readonly layer = Layer.effect(
    this,
    Effect.gen(function* () {
      const channels = yield* Ref.make(new Map<string, Channel>());
      const outcomes = yield* Ref.make(new Map<string, Deferred.Deferred<OperationOutcome>>());
      const revoked = yield* Ref.make(new Set<string>());
      const logs = yield* Ref.make(
        new Map<
          string,
          { readonly lines: ReadonlyArray<StoredLogLine>; readonly nextSeq: number }
        >(),
      );

      const taken = yield* Ref.make(new Map<string, { session: string; next: number }>());

      // Creates the channel on first use. A follower must store its channel before it waits on the signal.
      const channelOf = (vmId: string): Effect.Effect<Channel> =>
        Effect.gen(function* () {
          const signal = yield* Deferred.make<void>();
          return yield* Ref.modify(channels, (map): readonly [Channel, Map<string, Channel>] => {
            const existing = map.get(vmId);
            if (existing) return [existing, map];
            const created: Channel = { log: [], acknowledged: 0, nextSeq: 1, signal };
            return [created, new Map(map).set(vmId, created)];
          });
        });

      // The numbering restarts at 1 when the panel restarts, but an agent resumes from the number it last acknowledged. Until
      // an agent acknowledges an event in this run, the events the log holds take the agent's cursor as their first number:
      // the agent refuses a gap (agent sync.ts recordEvent), and it has not seen any of these events. Once acknowledged, the
      // numbers are never changed again.
      const alignTo = (vmId: string, cursor: number): Effect.Effect<void> =>
        channelOf(vmId).pipe(
          Effect.andThen(
            Ref.update(channels, (map) => {
              const current = map.get(vmId);
              if (current === undefined || current.acknowledged > 0) return map;
              const log = current.log.map((entry, index) => ({
                seq: cursor + index,
                event: entry.event,
              }));
              return new Map(map).set(vmId, { ...current, log, nextSeq: cursor + log.length });
            }),
          ),
        );

      // Waits until an event at or after `cursor` exists, then returns those events. The channel is read (with its
      // signal) before the wait, so a publish in between completes the signal and the wait returns at once.
      const ready = (
        vmId: string,
        cursor: number,
      ): Effect.Effect<ReadonlyArray<SyncEvent>, CursorBehind | VmRevoked> =>
        Effect.gen(function* () {
          if ((yield* Ref.get(revoked)).has(vmId))
            return yield* Effect.fail(new VmRevoked({ vmId }));
          const channel = yield* channelOf(vmId);
          if (cursor <= channel.acknowledged)
            return yield* Effect.fail(
              new CursorBehind({ vmId, fromSeq: cursor, acknowledged: channel.acknowledged }),
            );
          const events = channel.log.filter((event) => event.seq >= cursor);
          if (events.length > 0) return events;
          yield* Deferred.await(channel.signal);
          return yield* ready(vmId, cursor);
        });

      return {
        // The number is taken and the event stored in one Ref update, so two publishes never share a number.
        publish: (vmId, event) =>
          Effect.gen(function* () {
            const fresh = yield* Deferred.make<void>();
            const [seq, previous] = yield* Ref.modify(
              channels,
              (
                map,
              ): readonly [readonly [number, Deferred.Deferred<void>], Map<string, Channel>] => {
                const current: Channel = map.get(vmId) ?? {
                  log: [],
                  acknowledged: 0,
                  nextSeq: 1,
                  signal: fresh,
                };
                const next: Channel = {
                  ...current,
                  log: [...current.log, { seq: current.nextSeq, event }],
                  nextSeq: current.nextSeq + 1,
                  signal: fresh,
                };
                return [[current.nextSeq, current.signal], new Map(map).set(vmId, next)];
              },
            );
            yield* Deferred.succeed(previous, undefined);
            return seq;
          }),

        ack: (vmId, seq) =>
          Ref.update(channels, (map) => {
            const current = map.get(vmId);
            if (!current || seq <= current.acknowledged) return map;
            return new Map(map).set(vmId, {
              ...current,
              acknowledged: seq,
              log: current.log.filter((event) => event.seq > seq),
            });
          }),

        pushLogs: (replicaId, lines) =>
          Ref.update(logs, (map) => {
            const window = map.get(replicaId) ?? { lines: [], nextSeq: 1 };
            const added = lines.map((line, index) => ({
              seq: window.nextSeq + index,
              at: line.at,
              line: line.line,
            }));
            return new Map(map).set(replicaId, {
              nextSeq: window.nextSeq + added.length,
              lines: [...window.lines, ...added].slice(-LOG_WINDOW_LINES),
            });
          }),
        takenLogs: (replicaId, session) =>
          Ref.get(taken).pipe(
            Effect.map((map) => {
              const held = map.get(replicaId);
              return held?.session === session ? held.next : undefined;
            }),
          ),
        markLogsTaken: (replicaId, session, next) =>
          Ref.update(taken, (map) => new Map(map).set(replicaId, { session, next })),
        readLogs: (replicaId, from) =>
          Ref.get(logs).pipe(
            Effect.map((map) =>
              (map.get(replicaId)?.lines ?? []).filter((line) => isAfter(line, from)),
            ),
          ),

        revoke: (vmId) => Ref.update(revoked, (set) => new Set(set).add(vmId)),
        isRevoked: (vmId) => Ref.get(revoked).pipe(Effect.map((set) => set.has(vmId))),

        follow: (vmId, fromSeq) =>
          Stream.fromEffect(alignTo(vmId, fromSeq)).pipe(
            Stream.flatMap(() =>
              Stream.unfold(fromSeq, (cursor) =>
                ready(vmId, cursor).pipe(
                  Effect.map(
                    (events) => [events, (events[events.length - 1]?.seq ?? cursor) + 1] as const,
                  ),
                ),
              ).pipe(Stream.flatMap(Stream.fromIterable)),
            ),
          ),

        expectOutcome: (vmId, operationId) =>
          Effect.gen(function* () {
            const deferred = yield* Deferred.make<OperationOutcome>();
            yield* Ref.update(outcomes, (map) =>
              new Map(map).set(key(vmId, operationId), deferred),
            );
            return deferred;
          }),

        complete: (vmId, operationId, outcome) =>
          Effect.gen(function* () {
            const id = key(vmId, operationId);
            const deferred = (yield* Ref.get(outcomes)).get(id);
            if (!deferred) return false;
            yield* Ref.update(outcomes, (map) => {
              const next = new Map(map);
              next.delete(id);
              return next;
            });
            return yield* Deferred.succeed(deferred, outcome);
          }),
      };
    }),
  );
}
