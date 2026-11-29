// Converge the actual replicas to the desired ones (T029). Make-before-break, as in the API drain:
// every start runs before any stop, so a replacement is running before the copy it replaces is removed.

import type { DesiredStateStore, StoreRefusal } from "@/reconcile/store";
import type { Executor, Refusal, Replica, Result } from "@/reconcile/types";
import { fixOf, message } from "@/reconcile/types";

export type Action = { readonly kind: "start" | "stop"; readonly replica: Replica };

export type ConvergeRefusal = Refusal<"executor"> & { readonly done: ReadonlyArray<Action> };

export type BootOutcome =
  | { readonly kind: "no-state" }
  | {
      readonly kind: "converged";
      readonly version: number;
      readonly actions: ReadonlyArray<Action>;
    };

// A replica is identified by id and image: a new image is a new replica, so it is started and the old one stopped.
const keyOf = (replica: Replica): string => `${replica.id}@${replica.image}`;

// Pure planner. Starts keep desired order and stops keep actual order, so the plan is deterministic.
export const planConverge = (
  desired: ReadonlyArray<Replica>,
  actual: ReadonlyArray<Replica>,
): ReadonlyArray<Action> => {
  const wanted = new Map(desired.map((replica) => [keyOf(replica), replica]));
  const running = new Map(actual.map((replica) => [keyOf(replica), replica]));
  const starts = [...wanted].flatMap(([key, replica]) =>
    running.has(key) ? [] : [{ kind: "start" as const, replica }],
  );
  const stops = [...running].flatMap(([key, replica]) =>
    wanted.has(key) ? [] : [{ kind: "stop" as const, replica }],
  );
  return [...starts, ...stops];
};

export const converge = async (
  desired: ReadonlyArray<Replica>,
  actual: ReadonlyArray<Replica>,
  executor: Executor,
): Promise<Result<ReadonlyArray<Action>, ConvergeRefusal>> => {
  const done: Action[] = [];
  for (const action of planConverge(desired, actual)) {
    try {
      if (action.kind === "start") await executor.start(action.replica);
      else await executor.stop(action.replica);
    } catch (error) {
      return {
        ok: false,
        error: {
          kind: "executor",
          cause: `${action.kind} ${keyOf(action.replica)} failed: ${message(error)}`,
          fix: fixOf(
            error,
            "check the runtime for this replica; the next converge run plans the rest from the actual state",
          ),
          done,
        },
      };
    }
    done.push(action);
  }
  return { ok: true, value: done };
};

export const bootRecovery = async (
  store: DesiredStateStore,
  executor: Executor,
): Promise<Result<BootOutcome, StoreRefusal | ConvergeRefusal>> => {
  const loaded = await store.load();
  if (!loaded.ok) {
    if (loaded.error.kind === "no-state") return { ok: true, value: { kind: "no-state" } };
    return loaded;
  }
  let actual: ReadonlyArray<Replica>;
  try {
    actual = await executor.list();
  } catch (error) {
    return {
      ok: false,
      error: {
        kind: "executor",
        cause: `could not list running replicas: ${message(error)}`,
        fix: fixOf(
          error,
          "check the runtime is reachable; boot recovery retries on the next start",
        ),
        done: [],
      },
    };
  }
  const result = await converge(loaded.value.replicas, actual, executor);
  if (!result.ok) return result;
  return {
    ok: true,
    value: { kind: "converged", version: loaded.value.version, actions: result.value },
  };
};
