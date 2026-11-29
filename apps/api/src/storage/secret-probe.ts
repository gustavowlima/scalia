// The production storage probe (T064, ADR-030): the S3 credential is the organization secret the connection names
// (credentialSecretName), whose value is JSON {"accessKeyId": "...", "secretAccessKey": "..."}. The secret is opened with the
// organization's data key on the probe's first request, and every step of the validation reuses the same client.
import { Schema } from "effect";
import type { SecretKeys, StorageProbeFactory } from "@/rpc/handlers";
import type { Store } from "@/rpc/store";
import { openCurrent } from "@/secrets/stored";
import type { StorageProbePort } from "@/storage/connection";
import { createS3Probe } from "@/storage/s3-port";

const S3Credential = Schema.fromJsonString(
  Schema.Struct({ accessKeyId: Schema.String, secretAccessKey: Schema.String }),
);
const decodeCredential = Schema.decodeUnknownOption(S3Credential);

export const CREDENTIAL_FORMAT =
  '{"accessKeyId": "<access key id>", "secretAccessKey": "<secret access key>"}';

export const secretStorageProbe =
  (store: Store, keys: SecretKeys): StorageProbeFactory =>
  (input, orgId) => {
    let probe: Promise<StorageProbePort> | undefined;
    const resolve = (): Promise<StorageProbePort> => {
      probe ??= (async () => {
        const scope = { scopeType: "org" as const, scopeId: orgId };
        const secret = await store.secrets.get(scope, input.credentialSecretName);
        if (secret === undefined || secret.deleted)
          throw new Error(
            `no organization secret named "${input.credentialSecretName}" holds the S3 credential; create it with the value ${CREDENTIAL_FORMAT}`,
          );
        const key = await keys.dataKey(scope);
        if (!key.ok) throw new Error(key.cause);
        const credential = decodeCredential(
          new TextDecoder().decode(await openCurrent(secret, key.key)),
        );
        if (credential._tag === "None")
          throw new Error(
            `secret "${input.credentialSecretName}" is not an S3 credential; its value must be ${CREDENTIAL_FORMAT}`,
          );
        return createS3Probe({
          endpoint: input.endpoint,
          bucket: input.bucket,
          region: input.region,
          accessKeyId: credential.value.accessKeyId,
          secretAccessKey: credential.value.secretAccessKey,
        });
      })();
      return probe;
    };
    return {
      put: async (key, body) => (await resolve()).put(key, body),
      get: async (key) => (await resolve()).get(key),
      list: async (prefix) => (await resolve()).list(prefix),
      remove: async (key) => (await resolve()).remove(key),
      objectLockEnabled: async () => (await resolve()).objectLockEnabled(),
    };
  };
