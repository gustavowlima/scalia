import { NotFound } from "@scalia/contracts";
import type { SecretScope } from "@/secrets/versions";

// The current (latest, non-deleted) version of one secret in one scope.
export type SecretHead = {
  readonly scope: SecretScope;
  readonly name: string;
  readonly deleted: boolean;
  readonly currentVersion: number;
};

export type ReleasePins = Readonly<Record<string, number>>;

const sameScope = (a: SecretScope, b: SecretScope): boolean =>
  a.serviceId === b.serviceId && a.environmentId === b.environmentId;

// A release pins the version numbers it will run with (T055). Only heads in the release's own
// environment are considered, so a preview never resolves a production secret.
export const resolveReleaseSecrets = (
  scope: SecretScope,
  names: ReadonlyArray<string>,
  currentVersions: ReadonlyArray<SecretHead>,
): ReleasePins => {
  const pins: Record<string, number> = {};
  for (const name of names) {
    const head = currentVersions.find((item) => item.name === name && sameScope(item.scope, scope));
    if (!head) {
      throw new NotFound({
        cause: `secret "${name}" does not exist in environment "${scope.environmentId}" of service "${scope.serviceId}"`,
        fix: `Create "${name}" in this environment, or remove it from the release. Environments do not inherit secrets from each other`,
      });
    }
    if (head.deleted) {
      throw new NotFound({
        cause: `secret "${name}" is deleted in environment "${scope.environmentId}"`,
        fix: `Set "${name}" again in this environment, or remove it from the release`,
      });
    }
    pins[name] = head.currentVersion;
  }
  return pins;
};
