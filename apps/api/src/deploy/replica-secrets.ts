// The secrets of a replica (ADR-019, T056): the current version of every service-scoped secret, sealed to the delivery key of
// the VM the replica is placed on. The replica path sends the bundle with secrets.deliver before it installs the unit, and the
// unit mounts SECRETS_ROOT/<replica> read-only at /run/secrets. A service with no secrets gets no bundle and no mount.
import { Conflict } from "@scalia/contracts";
import { type DeliveryBundle, deliverToVm } from "@scalia/delivery";
import { Context, Effect, Layer } from "effect";
import type { SecretKeys } from "@/rpc/handlers";
import type { Store } from "@/rpc/store";

export class ReplicaSecrets extends Context.Service<
  ReplicaSecrets,
  {
    readonly bundleFor: (
      serviceId: string,
      vmId: string,
    ) => Effect.Effect<DeliveryBundle | undefined, Conflict>;
  }
>()("api/deploy/ReplicaSecrets") {}

// No secret store connected: no replica gets secrets (tests, and the in-memory panel).
export const noReplicaSecrets = Layer.succeed(ReplicaSecrets, {
  bundleFor: () => Effect.succeed(undefined),
});

export const replicaSecretsWith = (input: {
  readonly store: Store;
  readonly keys: SecretKeys;
  // The VM's registered delivery key (vm.delivery_public_key), or null when it has none.
  readonly deliveryKeyOf: (vmId: string) => Effect.Effect<string | null>;
}) =>
  Layer.succeed(ReplicaSecrets, {
    bundleFor: (serviceId, vmId) =>
      Effect.gen(function* () {
        const scope = { scopeType: "service" as const, scopeId: serviceId };
        const secrets = (yield* Effect.promise(() => input.store.secrets.list(scope))).filter(
          (secret) => !secret.deleted && secret.versions.length > 0,
        );
        if (secrets.length === 0) return undefined;
        const key = yield* Effect.promise(() => input.keys.dataKey(scope));
        if (!key.ok) return yield* Effect.fail(new Conflict({ cause: key.cause, fix: key.fix }));
        const publicKey = yield* input.deliveryKeyOf(vmId);
        if (publicKey === null)
          return yield* Effect.fail(
            new Conflict({
              cause: `VM ${vmId} has no delivery key, so the service's secrets cannot be sealed for it`,
              fix: "Register the VM again so it records its delivery key, then deploy again. No replica was started.",
            }),
          );
        const deliverables = secrets.map((secret) => {
          const latest = secret.versions.reduce((a, b) => (b.version > a.version ? b : a));
          return {
            name: secret.name,
            version: latest.version,
            binding: latest.binding,
            sealed: latest.sealed,
          };
        });
        return yield* Effect.tryPromise({
          try: () => deliverToVm(publicKey, deliverables, key.key),
          catch: (error) =>
            new Conflict({
              cause: `the service's secrets could not be sealed for VM ${vmId}: ${error instanceof Error ? error.message : String(error)}`,
              fix: "Check the secret versions named in the cause, then deploy again. No replica was started.",
            }),
        });
      }),
  });
