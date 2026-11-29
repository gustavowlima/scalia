// The sync handlers (T028): what the agent does with each event of agent.sync. Desired state goes to the store and then
// converges; address sets go to the DNS store; operations go to agent-exec over the exec socket (ADR-007). Each handler is
// an Effect with no requirements, so the session needs no host of its own.

import type { AddressRecord } from "@scalia/contracts";
import { Effect } from "effect";
import type { addressSetStore } from "@/net/dns";
import type { ExecLinkService } from "@/net/exec-link";
import { type OperationOutcome, SessionError, type SyncHandlerSet } from "@/net/sync";
import { converge } from "@/reconcile/converge";
import type { DesiredStateStore } from "@/reconcile/store";
import type { DesiredState, Executor } from "@/reconcile/types";
import { asResult, message } from "@/reconcile/types";

export type LogLevel = "info" | "warn" | "error";
// Every line the handlers write goes through this, which redacts it (see main.ts).
export type Say = (level: LogLevel, text: string) => Effect.Effect<void>;

export const makeSyncHandlers = (deps: {
  readonly store: DesiredStateStore;
  readonly executor: Executor;
  readonly link: ExecLinkService;
  readonly addressSets: ReturnType<typeof addressSetStore>;
  readonly say: Say;
}): Effect.Effect<SyncHandlerSet> =>
  Effect.gen(function* () {
    // ponytail: a failed converge is logged and the event is still acknowledged; the next boot or desired state retries.
    // Holding the ack until the converge succeeds is the upgrade path, once the panel can resend on a failed converge.
    // Stores the desired state, then converges to it. A stale or repeated version is not an error: the store keeps the
    // newer state. A converge failure is logged; the next boot or desired state plans the rest from the actual state.
    const desired = (next: DesiredState): Effect.Effect<void, SessionError> =>
      Effect.gen(function* () {
        const saved = yield* Effect.promise(() => deps.store.save(next));
        if (!saved.ok) {
          if (saved.error.kind === "io")
            return yield* Effect.fail(
              new SessionError({ cause: saved.error.cause, fix: saved.error.fix }),
            );
          yield* deps.say(
            "warn",
            `desired state version ${next.version} was not applied: ${saved.error.cause}. Fix: ${saved.error.fix}`,
          );
          return;
        }
        const actual = yield* Effect.tryPromise({
          try: () => deps.executor.list(),
          catch: (error) => message(error),
        }).pipe(
          Effect.catch((cause) =>
            deps
              .say(
                "error",
                `could not list the running replicas: ${cause}. Fix: check that systemctl and podman answer on this host`,
              )
              .pipe(Effect.as(undefined)),
          ),
        );
        if (actual === undefined) return;
        const result = yield* Effect.promise(() => converge(next.replicas, actual, deps.executor));
        if (result.ok)
          yield* deps.say(
            "info",
            `desired state version ${next.version} converged with ${result.value.length} actions`,
          );
        else
          yield* deps.say(
            "error",
            `desired state version ${next.version} did not converge: ${result.error.cause}. Fix: ${result.error.fix}`,
          );
      });

    const addressSets = (
      sets: Readonly<Record<string, ReadonlyArray<AddressRecord>>>,
    ): Effect.Effect<void, SessionError> =>
      deps.addressSets
        .replace(sets)
        .pipe(
          Effect.andThen(
            deps.say("info", `address sets updated: ${Object.keys(sets).length} sets`),
          ),
        );

    // An operation the executor refuses is answered with its cause, redacted, and logged the same way.
    const operation = (
      op: Parameters<SyncHandlerSet["operation"]>[0],
    ): Effect.Effect<OperationOutcome> =>
      Effect.gen(function* () {
        // agent-exec redacts its refusals before it sends them, so the text here is already safe to log.
        const result = yield* asResult(deps.link.operation(op));
        if (result.ok) {
          yield* deps.say("info", `operation ${op.op} applied`);
          return { ok: true } as const;
        }
        yield* deps.say(
          "warn",
          `operation ${op.op} refused: ${result.error.cause}. Fix: ${result.error.fix}`,
        );
        return { ok: false, cause: result.error.cause } as const;
      });

    return { desired, addressSets, operation };
  });
