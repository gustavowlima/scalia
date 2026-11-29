// The secrets of a replica (ADR-019, T056): the current version of every service-scoped secret, sealed to the delivery key of
// the VM the replica is placed on. The replica path sends the bundle with secrets.deliver before it installs the unit, and the
// unit mounts SECRETS_ROOT/<replica> read-only at /run/secrets. A service with no secrets gets no bundle and no mount.
import { Conflict } from "@scalia/contracts";
import {
  type DeliveredSecret,
  type DeliveryBundle,
  deliverToVm,
  type KeyBytes,
  open,
  type Sealed,
  sealForVm,
  versionAad,
} from "@scalia/delivery";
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
  // Values the platform derives for the service, delivered with its secrets: DATABASE_URL of a database it consumes (FR-027,
  // databases/consumer-url.ts). Absent: none.
  readonly linkedFor?: (
    serviceId: string,
  ) => Effect.Effect<ReadonlyArray<DeliveredSecret>, Conflict>;
}) =>
  Layer.succeed(ReplicaSecrets, {
    bundleFor: (serviceId, vmId) =>
      Effect.gen(function* () {
        const scope = { scopeType: "service" as const, scopeId: serviceId };
        const secrets = (yield* Effect.promise(() => input.store.secrets.list(scope))).filter(
          (secret) => !secret.deleted && secret.versions.length > 0,
        );
        const linked = input.linkedFor === undefined ? [] : yield* input.linkedFor(serviceId);
        if (secrets.length === 0 && linked.length === 0) return undefined;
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
        // A service secret named like a linked value wins: the person set it on purpose.
        const own = new Set(deliverables.map((secret) => secret.name));
        const extra = linked.filter((value) => !own.has(value.name));
        return yield* Effect.tryPromise({
          try: async () => {
            if (extra.length === 0) return deliverToVm(publicKey, deliverables, key.key);
            const opened = deliverables.length === 0 ? [] : await openAll(deliverables, key.key);
            return sealForVm(publicKey, [...opened, ...extra]);
          },
          catch: (error) =>
            new Conflict({
              cause: `the service's secrets could not be sealed for VM ${vmId}: ${error instanceof Error ? error.message : String(error)}`,
              fix: "Check the secret versions named in the cause, then deploy again. No replica was started.",
            }),
        });
      }),
  });

// The plaintext of each stored version, as the VM will receive it: sealed to a throwaway key and opened again would be the same
// values, so they are opened with the data key directly (deliverToVm does the same inside).
const openAll = async (
  deliverables: ReadonlyArray<{ name: string; version: number; binding: string; sealed: Sealed }>,
  dek: KeyBytes,
): Promise<ReadonlyArray<DeliveredSecret>> =>
  Promise.all(
    deliverables.map(async (secret) => ({
      name: secret.name,
      version: secret.version,
      value: new TextDecoder().decode(
        await open(dek, secret.sealed, versionAad(secret.binding, secret.version)),
      ),
    })),
  );
