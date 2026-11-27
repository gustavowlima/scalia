import { Schema } from "effect";
import type { KeyBytes, Sealed } from "@/crypto/envelope";
import { unwrapDek, wrapDek } from "@/crypto/envelope";

// KEK rotation (ADR-019). Each project DEK is wrapped by the KEK, and the KEK is versioned.
// A rotation re-wraps the DEKs under the new KEK and never touches secret_version rows: their
// values stay sealed by the same DEK. Sealing the KEK itself (systemd-creds) is infrastructure.

export type KekVersion = { readonly version: number };

// Mirrors project_key. Key bytes never live in this record; only the wrapped DEK does.
export type ProjectKeyRecord = {
  readonly id: string;
  readonly projectId: string;
  readonly version: number;
  readonly wrappedDek: Sealed;
  readonly kekVersion: number;
};

// Mirrors secret_version, reduced to what the rotation guard compares.
export type SecretVersionRow = {
  readonly id: string;
  readonly ciphertext: string;
  readonly nonce: string;
};

// Every refusal carries cause and fix (FR-072). Messages never include key material.
export class NoKekVersion extends Schema.TaggedError<NoKekVersion>()("NoKekVersion", {
  cause: Schema.String,
  fix: Schema.String,
}) {}

export class RotationNotForward extends Schema.TaggedError<RotationNotForward>()(
  "RotationNotForward",
  { cause: Schema.String, fix: Schema.String },
) {}

export class DekUnwrapFailed extends Schema.TaggedError<DekUnwrapFailed>()("DekUnwrapFailed", {
  cause: Schema.String,
  fix: Schema.String,
}) {}

export class SecretValuesChanged extends Schema.TaggedError<SecretValuesChanged>()(
  "SecretValuesChanged",
  { cause: Schema.String, fix: Schema.String },
) {}

export const currentKekVersion = (keks: ReadonlyArray<KekVersion>): number => {
  if (keks.length === 0) {
    throw new NoKekVersion({
      cause: "no KEK version is loaded",
      fix: "load the sealed KEK (systemd-creds) before reading or rotating project keys",
    });
  }
  return Math.max(...keks.map((kek) => kek.version));
};

export type RewrapInput = {
  readonly projectKey: ProjectKeyRecord;
  readonly oldKek: KeyBytes;
  readonly newKek: KeyBytes;
  readonly newKekVersion: number;
};

export type RewrappedKey = { readonly wrappedDek: Sealed; readonly kekVersion: number };

export const rewrapProjectKey = async (input: RewrapInput): Promise<RewrappedKey> => {
  const { projectKey, oldKek, newKek, newKekVersion } = input;
  if (newKekVersion <= projectKey.kekVersion) {
    throw new RotationNotForward({
      cause: `KEK version ${newKekVersion} is not greater than the version ${projectKey.kekVersion} stored on project key ${projectKey.id}`,
      fix: "rotate to a KEK version above the current one; a rotation only moves forward",
    });
  }
  let dek: KeyBytes;
  try {
    dek = await unwrapDek(oldKek, projectKey.wrappedDek);
  } catch {
    throw new DekUnwrapFailed({
      cause: `project key ${projectKey.id} does not unwrap with the given KEK (wrapped at kek_version ${projectKey.kekVersion})`,
      fix: `pass the KEK of version ${projectKey.kekVersion}; check the sealed KEK store holds that version`,
    });
  }
  try {
    return { wrappedDek: await wrapDek(newKek, dek), kekVersion: newKekVersion };
  } finally {
    dek.fill(0);
  }
};

export type KekRotationPlan = {
  readonly newKekVersion: number;
  readonly rewrap: ReadonlyArray<{
    readonly projectKeyId: string;
    readonly fromKekVersion: number;
  }>;
};

const byId = (a: ProjectKeyRecord, b: ProjectKeyRecord): number =>
  a.id < b.id ? -1 : Number(a.id > b.id);

// Pure: lists the project keys below the target version. Output holds ids and versions only, sorted
// by id, so the same input always yields the same plan regardless of input order.
export const planKekRotation = (input: {
  readonly projectKeys: ReadonlyArray<ProjectKeyRecord>;
  readonly keks: ReadonlyArray<KekVersion>;
  readonly newKekVersion: number;
}): KekRotationPlan => {
  const { projectKeys, keks, newKekVersion } = input;
  const highest = currentKekVersion(keks);
  if (!keks.some((kek) => kek.version === newKekVersion)) {
    throw new NoKekVersion({
      cause: `KEK version ${newKekVersion} is not loaded`,
      fix: "load the new KEK before planning its rotation",
    });
  }
  if (newKekVersion < highest) {
    throw new RotationNotForward({
      cause: `target KEK version ${newKekVersion} is below the loaded version ${highest}`,
      fix: "rotate to the highest loaded KEK version; a rotation only moves forward",
    });
  }
  const rewrap = [...projectKeys]
    .sort(byId)
    .filter((key) => key.kekVersion < newKekVersion)
    .map((key) => ({ projectKeyId: key.id, fromKekVersion: key.kekVersion }));
  return { newKekVersion, rewrap };
};

// Guard for the rule "a rotation never changes secret values". Compares ciphertext and nonce by id;
// a removed or added secret version counts as a change too.
export const assertValuesUntouched = (
  before: ReadonlyArray<SecretVersionRow>,
  after: ReadonlyArray<SecretVersionRow>,
): void => {
  const afterById = new Map(after.map((row) => [row.id, row]));
  const beforeIds = new Set(before.map((row) => row.id));
  const changed = before
    .filter((row) => {
      const next = afterById.get(row.id);
      return next === undefined || next.ciphertext !== row.ciphertext || next.nonce !== row.nonce;
    })
    .map((row) => row.id);
  const added = after.filter((row) => !beforeIds.has(row.id)).map((row) => row.id);
  const offending = [...changed, ...added];
  if (offending.length > 0) {
    throw new SecretValuesChanged({
      cause: `secret versions changed during a KEK rotation: ${offending.join(", ")}`,
      fix: "a rotation must only re-wrap project keys; find the code path that wrote these secret_version rows",
    });
  }
};
