// Desired-state store (T029, FR-064). The last desired state lives in one JSON file. Writes go to a
// temp file in the same directory and are renamed over the target, so a crash leaves either the old
// or the new file, never a half-written one.

import { mkdir, open, rename, rm } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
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

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const parseReplica = (value: unknown): Replica | null => {
  if (!isRecord(value)) return null;
  const { id, image } = value;
  return typeof id === "string" && id !== "" && typeof image === "string" && image !== ""
    ? { id, image }
    : null;
};

// Returns a canonical copy, or null when the shape is wrong. Used for both stored and incoming data.
const parseState = (value: unknown): DesiredState | null => {
  if (!isRecord(value)) return null;
  const { version, replicas } = value;
  if (typeof version !== "number" || !Number.isInteger(version) || version < 0) return null;
  if (!Array.isArray(replicas)) return null;
  const parsed = replicas.flatMap((item) => {
    const replica = parseReplica(item);
    return replica ? [replica] : [];
  });
  return parsed.length === replicas.length ? { version, replicas: parsed } : null;
};

const readState = async (path: string): Promise<Result<DesiredState, StoreRefusal>> => {
  const file = Bun.file(path);
  if (!(await file.exists()))
    return fail(
      "no-state",
      `no desired state at ${path}`,
      "run save once with the first desired state",
    );
  let text: string;
  try {
    text = await file.text();
  } catch (error) {
    return fail(
      "io",
      `could not read ${path}: ${message(error)}`,
      "check the file permissions for the agent user",
    );
  }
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

const sameReplicas = (a: DesiredState, b: DesiredState): boolean =>
  JSON.stringify(a.replicas) === JSON.stringify(b.replicas);

const writeAtomic = async (
  path: string,
  state: DesiredState,
): Promise<Result<DesiredState, StoreRefusal>> => {
  const dir = dirname(path);
  const temp = join(dir, `.${basename(path)}.${crypto.randomUUID()}.tmp`);
  try {
    await mkdir(dir, { recursive: true });
    const handle = await open(temp, "wx");
    try {
      await handle.writeFile(JSON.stringify(state, null, 2));
      // fsync before rename: without it a power loss can leave the renamed file empty.
      await handle.sync();
    } finally {
      await handle.close();
    }
    await rename(temp, path);
    return { ok: true, value: state };
  } catch (error) {
    const leftover = await rm(temp, { force: true }).then(
      () => "",
      (cleanupError: unknown) =>
        ` (temp file ${temp} also could not be removed: ${message(cleanupError)})`,
    );
    return fail(
      "io",
      `could not write ${path}: ${message(error)}${leftover}`,
      "check that the state directory exists and is writable by the agent user",
    );
  }
};

export const createDesiredStateStore = (path: string): DesiredStateStore => ({
  load: () => readState(path),
  save: async (desired) => {
    const valid = parseState(desired);
    if (!valid)
      return fail(
        "invalid",
        "desired state must have a non-negative integer version and replicas with non-empty id and image",
        "build the desired state from the panel message after validating it at the boundary",
      );
    const current = await readState(path);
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
    return writeAtomic(path, valid);
  },
});
