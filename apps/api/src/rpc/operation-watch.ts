// operation.watch (T044): the phases of one operation as they happen. The panel persists each phase change of a deploy or a
// rollback (deploy/operation.ts), so the stream reads the stored record on each poll and sends an event when the phase or
// the last completed step changes. It ends after the operation reaches done or rolled_back. Each poll authenticates the
// caller and checks read access to the operation's service again, so a revoked token or a removed member ends the stream.
import type { PanelRpcs } from "@scalia/contracts";
import { Duration, Effect, Ref, Schedule, Stream } from "effect";
import type { RpcGroup } from "effect/rpc";
import { environmentTarget, readAccess, required, serviceTarget } from "@/rpc/access";
import type { AuthenticatorShape } from "@/rpc/ports";
import { callerOf } from "@/rpc/ports";
import type { Store } from "@/rpc/store";

type WatchHandlers = Pick<RpcGroup.HandlersFrom<PanelRpcs>, "operation.watch">;

export const OPERATION_WATCH_POLL = Schedule.spaced(Duration.seconds(1));

const finished = (phase: string) => phase === "done" || phase === "rolled_back";

export const operationWatchProcedures = (
  store: Store,
  authenticator: AuthenticatorShape,
  poll: Schedule.Schedule<unknown> = OPERATION_WATCH_POLL,
) =>
  ({
    "operation.watch": (payload, { headers }) =>
      Stream.unwrap(
        Effect.gen(function* () {
          const last = yield* Ref.make<string | undefined>(undefined);
          const pollOnce = Effect.gen(function* () {
            const principal = yield* callerOf(authenticator, headers);
            const operation = yield* required(
              "operation",
              payload.operationId,
              () => store.operations.get(payload.operationId),
              "Check the operation id with operation.list",
            );
            const service = yield* Effect.promise(() => store.services.get(operation.targetId));
            const ancestry = yield* Effect.promise(() =>
              service === undefined
                ? environmentTarget(store, operation.targetId)
                : serviceTarget(store, service),
            );
            yield* readAccess(store, principal, "operation.watch", ancestry);
            const step = operation.completedSteps.at(-1) ?? "pending";
            const key = `${operation.phase}/${step}`;
            const changed = (yield* Ref.getAndSet(last, key)) !== key;
            const event = {
              operationId: operation.id,
              phase: operation.phase,
              step,
              ...(operation.error === undefined ? {} : { error: operation.error }),
              ...(operation.phaseTimes === undefined ? {} : { phaseTimes: operation.phaseTimes }),
            };
            return {
              events: changed ? [event] : [],
              done: finished(operation.phase),
            };
          });
          return Stream.fromEffectSchedule(pollOnce, poll).pipe(
            Stream.takeUntil((read) => read.done),
            Stream.flatMap((read) => Stream.fromIterable(read.events)),
          );
        }),
      ),
  }) satisfies WatchHandlers;
