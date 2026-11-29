// Desired-state store (T029, FR-064). The last desired state lives in one JSON file. Writes go to a
// temp file in the same directory and are renamed over the target, so a crash leaves either the old
// or the new file, never a half-written one.
//
// The disk work is Effect (FileSystem and Path services). The store's public API stays Promise-based
// because the reconcile loop and boot await it; each call runs its Effect with the layer given to the store.

import { BunServices } from "@effect/platform-bun";
import { Effect, FileSystem, Path, Predicate } from "effect";
import type { DesiredState, Refusal, Replica, Result } from "@/reconcile/types";
import { fail, message } from "@/reconcile/types";

export type StoreRefusal =
  | Refusal<"no-state">
  | Refusal<"corrupt">
  | Refusal<"stale">
  | Refusal<"invalid">
  | Refusal<"io">;

export type DesiredStateStore = {
  readonly load: () => Promise<Result<DesiredState, StoreRefusal>>;
  readonly save: (desired: DesiredState) => Promise<Result<DesiredState, StoreRefusal>>;
};

// A store operation: its result is a Result, never a failure, and it needs the file and path services.
type StoreProgram = Effect.Effect<
  Result<DesiredState, StoreRefusal>,
  never,
  FileSystem.FileSystem | Path.Path
>;

const encoder = new TextEncoder();

const parseReplica = (value: unknown): Replica | null => {
  if (!Predicate.isObject(value)) return null;
  const { id, image } = value;
  return typeof id === "string" && id !== "" && typeof image === "string" && image !== ""
    ? { id, image }
    : null;
};

// Returns a canonical copy, or null when the shape is wrong. Used for both stored and incoming data.
const parseState = (value: unknown): DesiredState | null => {
  if (!Predicate.isObject(value)) return null;
  const { version, replicas } = value;
  if (typeof version !== "number" || !Number.isInteger(version) || version < 0) return null;
  if (!Array.isArray(replicas)) return null;
  const parsed = replicas.flatMap((item) => {
    const replica = parseReplica(item);
    return replica ? [replica] : [];
  });
  return parsed.length === replicas.length ? { version, replicas: parsed } : null;
};

// Pure: turns the stored text into a desired state, or the refusal that says why it cannot be used.
const decodeStored = (text: string, path: string): Result<DesiredState, StoreRefusal> => {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch (error) {
    return fail(
      "corrupt",
      `${path} is not valid JSON: ${message(error)}`,
      "move the file aside to inspect it, then save a fresh desired state; the agent never overwrites it silently",
    );
  }
  const state = parseState(raw);
  if (!state)
    return fail(
      "corrupt",
      `${path} does not match the desired-state shape (version, replicas with id and image)`,
      "move the file aside to inspect it, then save a fresh desired state",
    );
  return { ok: true, value: state };
};

const readState = (path: string): StoreProgram =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const text = yield* fs.readFileString(path).pipe(
      Effect.map((value): Result<string, StoreRefusal> => ({ ok: true, value })),
      Effect.catch((error) =>
        Effect.succeed<Result<string, StoreRefusal>>(
          error.reason._tag === "NotFound"
            ? fail(
                "no-state",
                `no desired state at ${path}`,
                "run save once with the first desired state",
              )
            : fail(
                "io",
                `could not read ${path}: ${message(error)}`,
                "check the file permissions for the agent user",
              ),
        ),
      ),
    );
    return text.ok ? decodeStored(text.value, path) : text;
  });

const sameReplicas = (a: DesiredState, b: DesiredState): boolean =>
  JSON.stringify(a.replicas) === JSON.stringify(b.replicas);

// Writes text to a temp file, flushes it to disk, and renames it over the target. On any failure the temp file is
// removed, and the refusal says whether that cleanup also failed. Shared by the desired state and the Caddy config.
export const writeTextAtomic = (
  path: string,
  text: string,
): Effect.Effect<Result<void, Refusal<"io">>, never, FileSystem.FileSystem | Path.Path> =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const pathOf = yield* Path.Path;
    const dir = pathOf.dirname(path);
    const temp = pathOf.join(dir, `.${pathOf.basename(path)}.${crypto.randomUUID()}.tmp`);
    const written = yield* Effect.gen(function* () {
      yield* fs.makeDirectory(dir, { recursive: true });
      yield* Effect.scoped(
        Effect.gen(function* () {
          const file = yield* fs.open(temp, { flag: "wx" });
          yield* file.writeAll(encoder.encode(text));
          // fsync before rename: without it a power loss can leave the renamed file empty.
          yield* file.sync;
        }),
      );
      yield* fs.rename(temp, path);
    }).pipe(
      Effect.map((): Result<void, Refusal<"io">> => ({ ok: true, value: undefined })),
      Effect.catch((error) =>
        Effect.gen(function* () {
          const leftover = yield* fs.remove(temp, { force: true }).pipe(
            Effect.as(""),
            Effect.catch((cleanup) =>
              Effect.succeed(` (temp file ${temp} also could not be removed: ${message(cleanup)})`),
            ),
          );
          return fail(
            "io",
            `could not write ${path}: ${message(error)}${leftover}`,
            "check that the state directory exists and is writable by the agent user",
          );
        }),
      ),
    );
    return written;
  });

const writeAtomic = (path: string, state: DesiredState): StoreProgram =>
  Effect.gen(function* () {
    const written = yield* writeTextAtomic(path, JSON.stringify(state, null, 2));
    return written.ok ? { ok: true, value: state } : written;
  });

const saveState = (path: string, desired: DesiredState): StoreProgram =>
  Effect.gen(function* () {
    const valid = parseState(desired);
    if (!valid)
      return fail(
        "invalid",
        "desired state must have a non-negative integer version and replicas with non-empty id and image",
        "build the desired state from the panel message after validating it at the boundary",
      );
    const current = yield* readState(path);
    if (!current.ok && current.error.kind !== "no-state") return current;
    if (current.ok) {
      const stored = current.value;
      if (valid.version < stored.version)
        return fail(
          "stale",
          `version ${valid.version} is older than stored version ${stored.version}`,
          "send the newer desired state; an older one is a replayed or reordered message",
        );
      if (valid.version === stored.version) {
        if (sameReplicas(valid, stored)) return { ok: true, value: stored };
        return fail(
          "stale",
          `version ${valid.version} is already stored with different replicas`,
          "bump the version when the desired replicas change",
        );
      }
    }
    return yield* writeAtomic(path, valid);
  });

export const createDesiredStateStore = (path: string): DesiredStateStore => {
  const run = <A>(program: Effect.Effect<A, never, FileSystem.FileSystem | Path.Path>) =>
    Effect.runPromise(program.pipe(Effect.provide(BunServices.layer)));
  return {
    load: () => run(readState(path)),
    save: (desired) => run(saveState(path, desired)),
  };
};
