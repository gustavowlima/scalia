// The panel store keeps a secret by org, project or service; the versions module (secrets/versions.ts) reads only its name,
// versions and deleted flag. These helpers bridge the two, for every reader of a stored secret (secret.reveal, the storage
// probe's credential).
import type { KeyBytes } from "@/crypto/envelope";
import type { SecretRecord } from "@/rpc/store";
import { type SecretRecord as ModuleSecret, readSecretValue } from "@/secrets/versions";

// The module's scope is a placeholder: the store key already carries the panel scope.
const UNSCOPED = { serviceId: "", environmentId: "" };

export const moduleView = (record: SecretRecord): ModuleSecret => ({
  scope: UNSCOPED,
  name: record.name,
  deleted: record.deleted,
  versions: record.versions,
});

export const currentVersion = (record: SecretRecord): number =>
  record.versions.reduce((max, item) => Math.max(max, item.version), 0);

// The plaintext of the newest version. Throws NotFound for a deleted secret, as readSecretValue does.
export const openCurrent = (record: SecretRecord, key: KeyBytes): Promise<Uint8Array> =>
  readSecretValue(moduleView(record), currentVersion(record), key);
