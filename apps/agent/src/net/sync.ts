// Sync session for agent.sync (T028, ADR-009, spike D3). Each panel event carries a number that counts up by one.
// The agent acknowledges an event only after it has processed it, so a drop resumes from the first unacknowledged
// number, and the acknowledged number is kept on disk so a restart resumes there too. A desired-state version is
// applied only when it is newer than the stored one. The Effect RPC stream frames messages itself; the line framing
// in exec/agent-exec.ts is not reused here.

import { BunSocket } from "@effect/platform-bun";
import {
  type AddressRecord,
  type AgentOperation,
  AgentRpc,
  type SyncEvent,
} from "@scalia/contracts";
import {
  Context,
  Data,
  Effect,
  FileSystem,
  Layer,
  type Path,
  Schedule,
  Schema,
  Stream,
} from "effect";
import { RpcClient, RpcSerialization } from "effect/rpc";
import * as Socket from "effect/socket/Socket";
import { type LinkTls, mtlsWebSocket } from "@/net/identity";
import { writeTextAtomic } from "@/reconcile/store";
import type { DesiredState, Refusal, Result } from "@/reconcile/types";
import { fail, message } from "@/reconcile/types";

export type SyncState = {
  // Highest event number the agent has acknowledged; 0 before the first event.
  readonly lastAcked: number;
  // Event recorded but not yet acknowledged, if any.
  readonly pending: number | undefined;
  readonly desired: DesiredState | undefined;
};

export type SyncRefusal = Refusal<
  | "invalid-event-number"
  | "duplicate-event"
  | "event-gap"
  | "ack-backward"
  | "ack-unrecorded"
  | "invalid-desired-version"
  | "stale-desired"
>;

export type DesiredOutcome = {
  readonly outcome: "applied" | "skipped";
  readonly state: SyncState;
};

export const newSyncState: SyncState = { lastAcked: 0, pending: undefined, desired: undefined };

const isEventNumber = (n: number): boolean => Number.isSafeInteger(n) && n >= 1;

export const recordEvent = (state: SyncState, n: number): Result<SyncState, SyncRefusal> => {
  if (!isEventNumber(n))
    return fail(
      "invalid-event-number",
      `event number ${n} is not a positive integer`,
      "event numbers start at 1 and count up by one",
    );
  const expected = state.lastAcked + 1;
  if (n < expected || n === state.pending)
    return fail(
      "duplicate-event",
      `event ${n} was already seen`,
      `resume from event ${expected}; the panel must not resend acknowledged events`,
    );
  if (n > expected)
    return fail(
      "event-gap",
      `expected event ${expected} but got ${n}`,
      `resend from event ${expected}`,
    );
  return { ok: true, value: { ...state, pending: n } };
};

// ponytail: acks are one event at a time (record, process, ack). A batched ack needs a range check, add it when throughput needs it.
export const ack = (state: SyncState, n: number): Result<SyncState, SyncRefusal> => {
  if (n < state.lastAcked)
    return fail(
      "ack-backward",
      `ack ${n} is behind the acknowledged event ${state.lastAcked}`,
      "acks only move forward; keep the highest acknowledged number",
    );
  if (n === state.lastAcked) return { ok: true, value: state };
  if (n !== state.pending)
    return fail(
      "ack-unrecorded",
      `event ${n} was not recorded`,
      `record event ${n} before acknowledging it`,
    );
  return { ok: true, value: { ...state, lastAcked: n, pending: undefined } };
};

// Called when the socket drops: the recorded-but-unacknowledged event is forgotten, so the panel resends it.
export const disconnect = (state: SyncState): SyncState => ({ ...state, pending: undefined });

// The first event number the panel must resend after a drop.
export const resumeFrom = (state: SyncState): number => state.lastAcked + 1;

export const applyDesired = (
  state: SyncState,
  desired: DesiredState,
): Result<DesiredOutcome, SyncRefusal> => {
  if (!Number.isSafeInteger(desired.version) || desired.version < 1)
    return fail(
      "invalid-desired-version",
      `desired version ${desired.version} is not a positive integer`,
      "the panel must send versions starting at 1",
    );
  const stored = state.desired?.version ?? 0;
  if (desired.version === stored) return { ok: true, value: { outcome: "skipped", state } };
  if (desired.version < stored)
    return fail(
      "stale-desired",
      `desired version ${desired.version} is older than the stored version ${stored}`,
      "keep the stored state; the panel must send a version greater than the stored one",
    );
  return { ok: true, value: { outcome: "applied", state: { ...state, desired } } };
};

// ---- The session: connect, resume from the acknowledged number, process, acknowledge. ----

export type OperationOutcome =
  | { readonly ok: true }
  | { readonly ok: false; readonly cause: string };

// What the session does with each event. The host provides it: desired state goes to the store and the reconciler,
// address sets go to the DNS server, and operations go to agent-exec over its local socket.
export type SyncHandlerSet = {
  readonly desired: (desired: DesiredState) => Effect.Effect<void, SessionError>;
  readonly addressSets: (
    sets: Readonly<Record<string, ReadonlyArray<AddressRecord>>>,
  ) => Effect.Effect<void, SessionError>;
  readonly operation: (operation: AgentOperation) => Effect.Effect<OperationOutcome>;
};

export class SyncHandlers extends Context.Service<SyncHandlers, SyncHandlerSet>()(
  "agent/SyncHandlers",
) {}

export class SessionError extends Data.TaggedError("SessionError")<{
  readonly cause: string;
  readonly fix: string;
}> {}

// Reconnect after a failed session: 0.5 s growing by 1.5x, capped at 5 s, with no limit. Timing is a value.
export const RECONNECT = Schedule.min([
  Schedule.exponential("500 millis", 1.5),
  Schedule.spaced("5 seconds"),
]);

const CursorFile = Schema.Struct({ lastAcked: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)) });

// Reads the acknowledged number. A missing file is a first start (0); a damaged one stops the session, because
// resuming from a guessed number could skip or replay events.
const readCursor = (path: string): Effect.Effect<number, SessionError, FileSystem.FileSystem> =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const text = yield* fs.readFileString(path).pipe(
      Effect.map((value): string | undefined => value),
      Effect.catch((error) =>
        error.reason._tag === "NotFound"
          ? Effect.succeed(undefined)
          : Effect.fail(
              new SessionError({
                cause: `could not read ${path}: ${message(error)}`,
                fix: "check the file permissions for the agent user",
              }),
            ),
      ),
    );
    if (text === undefined) return 0;
    const parsed = yield* Effect.try({
      try: () => Schema.decodeUnknownSync(CursorFile)(JSON.parse(text)),
      catch: (error) => error,
    }).pipe(
      Effect.mapError(
        (error) =>
          new SessionError({
            cause: `${path} is not a sync cursor: ${message(error)}`,
            fix: "move the file aside; the session then resumes from event 1 and the panel resends",
          }),
      ),
    );
    return parsed.lastAcked;
  });

const saveCursor = (path: string, lastAcked: number) =>
  Effect.gen(function* () {
    const written = yield* writeTextAtomic(path, JSON.stringify({ lastAcked }));
    if (!written.ok)
      return yield* Effect.fail(
        new SessionError({ cause: written.error.cause, fix: written.error.fix }),
      );
  });

// The link's socket: with the VM's certificate when one is given (mTLS), otherwise the plain WebSocket of the platform.
export const clientLayer = (url: string, tls: LinkTls | undefined) =>
  RpcClient.layerProtocolSocket({ retryTransientErrors: false }).pipe(
    Layer.provide(
      Layer.mergeAll(
        RpcSerialization.layerJson,
        Socket.layerWebSocket(url).pipe(
          Layer.provide(
            tls === undefined ? BunSocket.layerWebSocketConstructor : mtlsWebSocket(tls),
          ),
        ),
      ),
    ),
  );

// The two calls the session makes back to the panel. Built once per connection from the RPC client.
type Panel = {
  readonly ack: (seq: number) => Effect.Effect<void, SessionError>;
  readonly result: (
    operationId: string,
    outcome: OperationOutcome,
  ) => Effect.Effect<void, SessionError>;
};

// The text of a failure's reason, when the runtime gives one. A WebSocket failure arrives as an event that says nothing.
const reasonText = (detail: unknown): string => {
  if (detail instanceof Error) return detail.message;
  if (typeof detail === "string") return detail;
  if (typeof detail === "object" && detail !== null && "message" in detail) {
    const text = detail.message;
    if (typeof text === "string" && text !== "") return text;
  }
  return "no reason given by the connection";
};

// A socket failure carries its reason (the refused connection, the closed stream); the reason is what the operator needs.
const describe = (error: unknown): string => {
  const reason =
    typeof error === "object" && error !== null && "reason" in error ? error.reason : undefined;
  const detail =
    typeof reason === "object" && reason !== null && "cause" in reason ? reason.cause : undefined;
  if (detail === undefined) return message(error);
  return `${message(error)} (${reasonText(detail)})`;
};

const panelError = (error: unknown): SessionError =>
  new SessionError({
    cause: `panel call failed: ${describe(error)}`,
    fix: "check that the panel URL (SCALIA_PANEL_URL) is reachable from this VM and accepts the agent link; the session reconnects and resends unacknowledged events",
  });

// Processes one event. The caller acknowledges it only after this succeeds, so an event that failed (or was cut off
// by a drop) is resent.
const processEvent = (
  event: SyncEvent["event"],
  panel: Panel,
  handlers: SyncHandlerSet,
): Effect.Effect<void, SessionError> => {
  if (event.kind === "desired")
    return handlers.desired({ version: event.version, replicas: event.replicas });
  if (event.kind === "address-sets") return handlers.addressSets(event.sets);
  return handlers
    .operation(event.operation)
    .pipe(Effect.flatMap((outcome) => panel.result(event.operationId, outcome)));
};

// One connection. It fails on any problem, and the caller reconnects. Starts after the boot step has finished.
const session = (
  url: string,
  cursorPath: string,
  tls: LinkTls | undefined,
  onSession: Effect.Effect<void> | undefined,
): Effect.Effect<void, SessionError, SyncHandlers | FileSystem.FileSystem | Path.Path> =>
  Effect.scoped(
    Effect.gen(function* () {
      const handlers = yield* SyncHandlers;
      const client = yield* RpcClient.make(AgentRpc);
      // The session's start work (the boot report) runs beside the stream, so a slow start never delays the events.
      if (onSession !== undefined) yield* Effect.forkScoped(onSession);
      const panel: Panel = {
        ack: (seq) => Effect.mapError(client["agent.ack"]({ seq }), panelError),
        result: (operationId, outcome) =>
          Effect.mapError(
            client["agent.result"]({
              operationId,
              ok: outcome.ok,
              ...(outcome.ok ? {} : { cause: outcome.cause }),
            }),
            panelError,
          ),
      };
      const lastAcked = yield* readCursor(cursorPath);
      let state: SyncState = { ...newSyncState, lastAcked };
      yield* Stream.runForEach(
        Stream.mapError(client["agent.sync"]({ fromSeq: resumeFrom(state) }), panelError),
        (item) =>
          Effect.gen(function* () {
            const recorded = recordEvent(state, item.seq);
            if (!recorded.ok) {
              // A duplicate is an event already acknowledged: skipped, never processed twice. A gap is a broken stream.
              if (recorded.error.kind === "duplicate-event") return;
              return yield* Effect.fail(
                new SessionError({ cause: recorded.error.cause, fix: recorded.error.fix }),
              );
            }
            state = recorded.value;
            yield* processEvent(item.event, panel, handlers);
            const acked = ack(state, item.seq);
            if (!acked.ok)
              return yield* Effect.fail(
                new SessionError({ cause: acked.error.cause, fix: acked.error.fix }),
              );
            state = acked.value;
            yield* saveCursor(cursorPath, state.lastAcked);
            yield* panel.ack(item.seq);
          }),
      );
      // The panel ended the stream: that is a dropped session too, so the caller reconnects and resumes.
      return yield* Effect.fail(
        new SessionError({
          cause: "the panel ended the sync stream",
          fix: "the session reconnects from the last acknowledged event",
        }),
      );
    }),
  ).pipe(Effect.provide(clientLayer(url, tls)));

// Runs the boot step first, then keeps one session open, reconnecting after any failure. The boot step is what makes
// the saved desired state and the sealed secrets live before the panel is contacted, so no session starts before it
// has run. It always completes: a refusal is reported by the boot step itself (its steps say what failed), and a
// damaged saved state must not keep the agent away from the panel that would send a fresh one.
// `report` sees every failed session before it is retried, so the operator can read why the link is down.
export const runSync = (options: {
  readonly url: string;
  readonly cursorPath: string;
  // The VM's certificate for mTLS. agent-net always passes one (main.ts refuses to start the link without it); the plain
  // socket is only for the tests that run the protocol over ws://.
  readonly tls?: LinkTls;
  readonly boot: Effect.Effect<unknown, never>;
  readonly report?: (error: SessionError) => Effect.Effect<void>;
  // Run at the start of every session, after it connects (the boot report). It never ends the session: its own failures
  // are its business, so it is typed without an error.
  readonly onSession?: Effect.Effect<void>;
}): Effect.Effect<never, SessionError, SyncHandlers | FileSystem.FileSystem | Path.Path> =>
  Effect.gen(function* () {
    yield* options.boot;
    return yield* session(options.url, options.cursorPath, options.tls, options.onSession).pipe(
      Effect.tapError((error) => options.report?.(error) ?? Effect.void),
      Effect.retry({ schedule: RECONNECT }),
      Effect.andThen(Effect.never),
    );
  });
