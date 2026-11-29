import { Effect, Predicate } from "effect";
// Shared shapes for the local reconciler (T029). Every refusal carries a kind, a cause and a fix.

export type Replica = { readonly id: string; readonly image: string };

export type DesiredState = { readonly version: number; readonly replicas: ReadonlyArray<Replica> };

export type Refusal<K extends string> = {
  readonly kind: K;
  readonly cause: string;
  readonly fix: string;
};

export type Result<T, E> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly error: E };

// The runtime the reconciler drives. `list` reports what is actually running.
export type Executor = {
  readonly list: () => Promise<ReadonlyArray<Replica>>;
  readonly start: (replica: Replica) => Promise<void>;
  readonly stop: (replica: Replica) => Promise<void>;
};

export const fail = <K extends string>(kind: K, cause: string, fix: string) =>
  ({ ok: false, error: { kind, cause, fix } }) as const;

// A failure that is not an Error (a typed failure decoded from the panel, a plain object) gives its own message field, or its
// JSON: String() of an object printed "[object Object]" and lost the cause (seen on the metrics push).
export const message = (error: unknown): string =>
  error instanceof Error
    ? error.message
    : Predicate.hasProperty(error, "message") && Predicate.isString(error.message)
      ? error.message
      : Predicate.isObject(error)
        ? JSON.stringify(error)
        : String(error);

// The fix an error carries (the executor's ExecutorError, a SecretsRestoreError), or the fallback for an error without one.
export const fixOf = (error: unknown, fallback: string): string =>
  error instanceof Error && "fix" in error && typeof error.fix === "string" ? error.fix : fallback;

// Runs an effect and gives its outcome as a Result value, for the Promise ports the reconciler awaits.
export const asResult = <A, E, R>(
  program: Effect.Effect<A, E, R>,
): Effect.Effect<Result<A, E>, never, R> =>
  program.pipe(
    Effect.match({
      onFailure: (error): Result<A, E> => ({ ok: false, error }),
      onSuccess: (value): Result<A, E> => ({ ok: true, value }),
    }),
  );
