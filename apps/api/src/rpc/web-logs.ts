// The 002-web logs read (FR-023, ADR-034): logs.query returns the newest lines each replica's agent holds in its window, and
// logs.tail follows them: the lines from `since`, then each new line after the last sequence number it took (agent/logs-tail.ts).
// Nothing is stored in the panel. Every read (each poll of a tail too) checks the caller's access to the service's logs, so a
// member removed while a tail is open is refused at its next poll. A replica whose VM is not answering is refused with its
// cause and fix, because its window cannot be read. handlers.ts spreads it in.
import {
  Conflict,
  type LogLine,
  NotFound,
  type PanelRpcs,
  ValidationError,
} from "@scalia/contracts";
import { Effect, Ref, type Schedule, Stream } from "effect";
import type { RpcGroup } from "effect/rpc";
import type { LogFrom, StoredLogLine } from "@/agent/hub";
import { LOG_TAIL_POLL } from "@/agent/logs-tail";
import { buildLogQuery } from "@/observability/query";
import { required, serviceTarget, windowQuery } from "@/rpc/access";
import { type AuthenticatorShape, callerOf } from "@/rpc/ports";
import type { ReleaseRecord, ServiceRecord, Store } from "@/rpc/store";
import type { ReplicaRef } from "@/vms/drain";
import { classifyPresence } from "@/vms/presence";

type LogsHandlers = Pick<RpcGroup.HandlersFrom<PanelRpcs>, "logs.query" | "logs.tail">;

// The hub's window read: the lines a replica's agent pushed, from `from` (a time or a sequence number).
export type LogsPort = {
  readonly read: (replicaId: string, from: LogFrom) => Effect.Effect<ReadonlyArray<StoredLogLine>>;
};

// No agent link is wired: no window exists, so no line is read.
export const noLogs: LogsPort = { read: () => Effect.succeed([]) };

// The lines logs.query returns at most (the newest of the selected replicas). logs.tail is not capped: it follows the window.
const QUERY_LINES = 100;
const ONE_HOUR_MS = 60 * 60 * 1000;
const STALE = "not answering: no contact for more than 60 s";

// Replica ids are "<releaseId>-<index>" (rpc/handlers.ts replicaActions), so the release is named by the id itself.
const releaseOfReplica = <R extends { readonly id: string }>(
  replicaId: string,
  releases: ReadonlyArray<R>,
): R | undefined =>
  releases.find(
    (release) =>
      replicaId.startsWith(`${release.id}-`) &&
      /^\d+$/.test(replicaId.slice(release.id.length + 1)),
  );

type Selected = { readonly replica: ReplicaRef; readonly release: ReleaseRecord };
type Filter = { readonly replicaId?: string; readonly releaseNumber?: number };

// The since a request reads from: the given time, or the last hour. A time that does not parse is refused.
const sinceOf = (given: string | undefined, now: number) =>
  Effect.gen(function* () {
    const since = given ?? new Date(now - ONE_HOUR_MS).toISOString();
    if (Number.isNaN(Date.parse(since)))
      return yield* Effect.fail(
        new ValidationError({
          field: "since",
          cause: `since is not a time: ${since}`,
          fix: "Send an ISO 8601 time such as 2026-11-28T12:00:00Z, or leave it out for the last hour",
        }),
      );
    return since;
  });

// The replicas of the service the request names. A replica id the service does not own is refused.
const selectReplicas = (store: Store, service: ServiceRecord, filter: Filter) =>
  Effect.gen(function* () {
    const releases = yield* Effect.promise(() => store.releases.list(service.id));
    const replicas = yield* Effect.promise(() => store.replicas.list());
    const selected = replicas.flatMap((replica): Selected[] => {
      const release = releaseOfReplica(replica.id, releases);
      if (release === undefined) return [];
      if (filter.replicaId !== undefined && replica.id !== filter.replicaId) return [];
      if (filter.releaseNumber !== undefined && release.number !== filter.releaseNumber) return [];
      return [{ replica, release }];
    });
    if (filter.replicaId !== undefined && selected.length === 0)
      return yield* Effect.fail(
        new NotFound({
          cause: `replica ${filter.replicaId} is not a replica of service ${service.id}`,
          fix: "Check the replica id in the service's Releases tab or in the logs filter",
        }),
      );
    return selected;
  });

// Every selected replica's VM must be answering: a window of a silent VM is not current, so it is refused.
const requireAnswering = (store: Store, selected: ReadonlyArray<Selected>, now: number) =>
  Effect.all(
    selected.map(({ replica }) =>
      Effect.promise(() => store.vms.get(replica.vmId)).pipe(
        Effect.flatMap((vm) => {
          const presence = classifyPresence({
            lastSeenAt: vm?.lastSeenAt ? Date.parse(vm.lastSeenAt) : null,
            now,
          });
          if (presence === "reachable") return Effect.void;
          return Effect.fail(
            new Conflict({
              cause: `the VM ${replica.vmId} of replica ${replica.id} is ${presence === "unknown" ? "not yet in contact" : STALE}, so its logs cannot be read`,
              fix: "Wait until the server shows Online again, then reload the logs",
            }),
          );
        }),
      ),
    ),
    { concurrency: "unbounded", discard: true },
  );

const toLogLine =
  (serviceId: string, { replica, release }: Selected) =>
  (line: StoredLogLine): typeof LogLine.Type => ({
    serviceId,
    releaseNumber: release.number,
    replicaId: replica.id,
    at: line.at,
    line: line.line,
    seq: line.seq,
  });

const byTime = (a: typeof LogLine.Type, b: typeof LogLine.Type) =>
  Date.parse(a.at) - Date.parse(b.at);

// The access check of a logs read: the caller must read this service's logs in its tenant (FR-023). It runs at every read.
const authorizeLogs = (
  store: Store,
  principal: Parameters<typeof windowQuery>[1],
  ancestry: Parameters<typeof windowQuery>[2],
  service: ServiceRecord,
  payload: { readonly releaseNumber?: number | undefined; readonly replicaId?: string | undefined },
  since: string,
  now: number,
) =>
  windowQuery(store, principal, ancestry, (tenant) =>
    buildLogQuery({
      tenant,
      serviceId: service.id,
      ...(payload.releaseNumber === undefined ? {} : { release: String(payload.releaseNumber) }),
      ...(payload.replicaId === undefined ? {} : { replica: payload.replicaId }),
      from: new Date(since),
      to: new Date(now),
      limit: QUERY_LINES,
    }),
  );

// A resumed tail's `after` must be a sequence the window has numbered: a client holding a later one than the window's newest
// line has lines from before the panel's window started again, and the lines the window numbers up to it would be hidden.
// `after` equal to the newest line is the normal caught-up reconnect and is allowed. Checked only while the cursor still is
// the client's `after` (no line of the replica taken yet), so the window is read once, not on every poll.
const requireResumable = (
  logs: LogsPort,
  replicaId: string,
  after: number,
  cursors: Ref.Ref<Map<string, number>>,
) =>
  Effect.gen(function* () {
    if ((yield* Ref.get(cursors)).get(replicaId) !== after) return;
    const held = yield* logs.read(replicaId, {});
    const newest = held[held.length - 1]?.seq ?? 0;
    if (after <= newest) return;
    return yield* Effect.fail(
      new Conflict({
        cause: `the panel holds lines of replica ${replicaId} only up to sequence ${newest}, not ${after}: its window started again when the panel restarted`,
        fix: "Reload the logs to start again from the current window",
      }),
    );
  });

export const webLogProcedures = (
  store: Store,
  authenticator: AuthenticatorShape,
  logs: LogsPort,
  poll: Schedule.Schedule<number> = LOG_TAIL_POLL,
) =>
  ({
    "logs.query": (payload, { headers }) =>
      Effect.gen(function* () {
        const principal = yield* callerOf(authenticator, headers);
        const service = yield* required(
          "service",
          payload.serviceId,
          () => store.services.get(payload.serviceId),
          "Check the service id, or create the service first",
        );
        const ancestry = yield* Effect.promise(() => serviceTarget(store, service));
        const now = Date.now();
        const since = yield* sinceOf(payload.since, now);
        yield* authorizeLogs(store, principal, ancestry, service, payload, since, now);
        const selected = yield* selectReplicas(store, service, payload);
        yield* requireAnswering(store, selected, now);
        const lines = yield* Effect.all(
          selected.map((item) =>
            logs
              .read(item.replica.id, { since })
              .pipe(Effect.map((window) => window.map(toLogLine(service.id, item)))),
          ),
          { concurrency: "unbounded" },
        );
        return lines.flat().sort(byTime).slice(-QUERY_LINES);
      }),

    // The stream starts with the lines since the given time, then yields each new line while the client stays connected. Each
    // poll authenticates the caller again and looks the service up again, then checks the access: a token revoked, a member
    // removed from the project, or a service deleted is refused at the next poll (the stream ends with its cause and fix). A
    // refusal (a replica not on an answering VM) ends the stream the same way. Each poll reads every selected replica after its
    // sequence cursor. The client reconnects with `after` (the sequence of the last line it holds for its replicaId), so it
    // resumes exactly after that line; without `after` it resumes from `since`.
    "logs.tail": (payload, { headers }) =>
      Stream.unwrap(
        Effect.gen(function* () {
          const since = yield* sinceOf(payload.since, Date.now());
          // A sequence belongs to one replica, so `after` without replicaId is refused rather than applied to every replica.
          if (payload.after !== undefined && payload.replicaId === undefined)
            return yield* Effect.fail(
              new ValidationError({
                field: "after",
                cause: "after is a sequence number of one replica, so it needs replicaId",
                fix: "Send replicaId with after, or resume from since",
              }),
            );
          // Per replica: the sequence number of the last line taken. A resumed tail starts after `after` for its replica; every
          // other replica reads from `since` until it has a line.
          const cursors = yield* Ref.make(
            new Map<string, number>(
              payload.replicaId !== undefined && payload.after !== undefined
                ? [[payload.replicaId, payload.after]]
                : [],
            ),
          );
          const pollOnce = Effect.gen(function* () {
            const principal = yield* callerOf(authenticator, headers);
            const service = yield* required(
              "service",
              payload.serviceId,
              () => store.services.get(payload.serviceId),
              "Check the service id, or create the service first",
            );
            const ancestry = yield* Effect.promise(() => serviceTarget(store, service));
            const now = Date.now();
            yield* authorizeLogs(store, principal, ancestry, service, payload, since, now);
            const selected = yield* selectReplicas(store, service, payload);
            yield* requireAnswering(store, selected, now);
            // The client's `after` is checked while no line of its replica has been taken yet: a sequence the window never
            // numbered (the panel restarted and the window started again) would hide the lines after it.
            if (payload.replicaId !== undefined && payload.after !== undefined)
              yield* requireResumable(logs, payload.replicaId, payload.after, cursors);
            const read = yield* Effect.all(
              selected.map((item) =>
                Effect.gen(function* () {
                  const after = (yield* Ref.get(cursors)).get(item.replica.id);
                  const lines = yield* logs.read(
                    item.replica.id,
                    after === undefined ? { since } : { afterSeq: after },
                  );
                  return { item, lines };
                }),
              ),
              { concurrency: "unbounded" },
            );
            yield* Ref.update(cursors, (map) => {
              const next = new Map(map);
              for (const { item, lines } of read) {
                // The window holds lines in sequence order, so the last one is the newest taken.
                const last = lines[lines.length - 1];
                if (last !== undefined) next.set(item.replica.id, last.seq);
              }
              return next;
            });
            return read
              .flatMap(({ item, lines }) => lines.map(toLogLine(service.id, item)))
              .sort(byTime);
          });
          return Stream.fromEffectSchedule(pollOnce, poll).pipe(
            Stream.flatMap(Stream.fromIterable),
          );
        }),
      ),
  }) satisfies LogsHandlers;
