import { NotFound } from "@scalia/contracts";
import type { KeyBytes, Sealed } from "@/crypto/envelope";
import { open, seal } from "@/crypto/envelope";

// A secret is one name inside one scope (service + environment). Each version is a sealed
// snapshot that is never edited: there is no update, only create and read (T054).
export type SecretScope = { readonly serviceId: string; readonly environmentId: string };

// AAD binds a sealed value to its scope, name and version, so a ciphertext cannot be moved to
// another secret or version without failing authentication.
export const versionAad = (binding: string, version: number): string => `${binding}#v${version}`;

export type SecretVersion = {
  readonly version: number;
  readonly binding: string;
  readonly sealed: Sealed;
};

export type SecretRecord = {
  readonly scope: SecretScope;
  readonly name: string;
  readonly deleted: boolean;
  readonly versions: ReadonlyArray<SecretVersion>;
};

export const createSecretVersion = async (
  existingVersions: ReadonlyArray<SecretVersion>,
  dek: KeyBytes,
  plaintext: Uint8Array<ArrayBuffer>,
  binding: string,
): Promise<SecretVersion> => {
  const highest = existingVersions.reduce((max, item) => Math.max(max, item.version), 0);
  const version = highest + 1;
  return { version, binding, sealed: await seal(dek, plaintext, versionAad(binding, version)) };
};

// Marks the secret deleted. Versions are kept so the audit path can still read them.
export const deleteSecret = (secret: SecretRecord): SecretRecord => ({ ...secret, deleted: true });

const openVersion = async (
  secret: SecretRecord,
  version: number,
  dek: KeyBytes,
): Promise<Uint8Array<ArrayBuffer>> => {
  const found = secret.versions.find((item) => item.version === version);
  if (!found) {
    throw new NotFound({
      cause: `secret "${secret.name}" has no version ${version}`,
      fix: "Read a version that exists; list the secret's versions first",
    });
  }
  return open(dek, found.sealed, versionAad(found.binding, found.version));
};

// Normal read. A deleted secret never returns its value here.
export const readSecretValue = async (
  secret: SecretRecord,
  version: number,
  dek: KeyBytes,
): Promise<Uint8Array<ArrayBuffer>> => {
  if (secret.deleted) {
    throw new NotFound({
      cause: `secret "${secret.name}" is deleted`,
      fix: "A deleted secret has no normal read; use the audit path to read its older versions",
    });
  }
  return openVersion(secret, version, dek);
};

// Audit-only read: works on deleted secrets. The caller must write the audit record itself.
export const readVersionForAudit = (
  secret: SecretRecord,
  version: number,
  dek: KeyBytes,
): Promise<Uint8Array<ArrayBuffer>> => openVersion(secret, version, dek);
