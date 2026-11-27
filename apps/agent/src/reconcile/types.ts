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

export const message = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);
