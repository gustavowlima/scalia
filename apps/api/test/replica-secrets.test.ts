import { expect, test } from "bun:test";
import { openDelivery } from "@scalia/delivery";
import { Effect } from "effect";
import { generateKey } from "@/crypto/envelope";
import { databaseUrl } from "@/databases/consumer-url";
import { ReplicaSecrets, replicaSecretsWith } from "@/deploy/replica-secrets";
import type { SecretKeys } from "@/rpc/handlers";
import { createInMemoryStore, secretBinding } from "@/rpc/store";
import { createSecretVersion } from "@/secrets/versions";

// T056 (gap found on 2026-11-29): a replica gets the current version of each service-scoped secret, sealed to its VM.
const dek = generateKey();
const keys: SecretKeys = { dataKey: async () => ({ ok: true, key: dek }) };
const scope = { scopeType: "service" as const, scopeId: "svc-1" };

const vmPair = () =>
  crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, ["deriveBits"]);
const rawOf = async (pair: CryptoKeyPair) =>
  new Uint8Array(await crypto.subtle.exportKey("raw", pair.publicKey)).toBase64();

const storeWithSecret = async () => {
  const store = createInMemoryStore();
  const encode = (value: string) => new TextEncoder().encode(value);
  const v1 = await createSecretVersion(
    [],
    dek,
    encode("old-value"),
    secretBinding(scope, "API_KEY"),
  );
  const v2 = await createSecretVersion(
    [v1],
    dek,
    encode("current-value"),
    secretBinding(scope, "API_KEY"),
  );
  await store.secrets.put({ ...scope, name: "API_KEY", deleted: false, versions: [v1, v2] });
  return store;
};

const bundleFor = (layer: ReturnType<typeof replicaSecretsWith>, vmId = "vm-1") =>
  Effect.runPromise(
    ReplicaSecrets.pipe(
      Effect.flatMap((secrets) => secrets.bundleFor("svc-1", vmId)),
      Effect.provide(layer),
      Effect.result,
    ),
  );

test("the bundle opens with the VM's key and carries each secret's current version", async () => {
  const pair = await vmPair();
  const publicKey = await rawOf(pair);
  const result = await bundleFor(
    replicaSecretsWith({
      store: await storeWithSecret(),
      keys,
      deliveryKeyOf: () => Effect.succeed(publicKey),
    }),
  );
  if (result._tag !== "Success" || result.success === undefined) throw new Error("no bundle");
  const opened = await openDelivery(pair.privateKey, result.success);
  expect(opened).toEqual([{ name: "API_KEY", version: 2, value: "current-value" }]);
});

test("a service with no secrets gets no bundle", async () => {
  const result = await bundleFor(
    replicaSecretsWith({
      store: createInMemoryStore(),
      keys,
      deliveryKeyOf: () => Effect.succeed(null),
    }),
  );
  expect(result._tag).toBe("Success");
  if (result._tag === "Success") expect(result.success).toBeUndefined();
});

test("a VM with no delivery key is refused with the fix", async () => {
  const result = await bundleFor(
    replicaSecretsWith({
      store: await storeWithSecret(),
      keys,
      deliveryKeyOf: () => Effect.succeed(null),
    }),
  );
  expect(result._tag).toBe("Failure");
  if (result._tag === "Failure") expect(result.failure.fix).toContain("Register the VM again");
});

// FR-027: a consumer service gets DATABASE_URL with its secrets; a secret it set itself under that name wins.
test("a linked DATABASE_URL is delivered with the service's secrets, and its own secret of that name wins", async () => {
  const pair = await vmPair();
  const publicKey = await rawOf(pair);
  const linkedFor = () =>
    Effect.succeed([
      { name: "DATABASE_URL", version: 1, value: databaseUrl("p@ss/word", "10.96.16.2") },
    ]);
  const withSecret = await bundleFor(
    replicaSecretsWith({
      store: await storeWithSecret(),
      keys,
      deliveryKeyOf: () => Effect.succeed(publicKey),
      linkedFor,
    }),
  );
  if (withSecret._tag !== "Success" || withSecret.success === undefined)
    throw new Error("no bundle");
  expect(await openDelivery(pair.privateKey, withSecret.success)).toEqual([
    { name: "API_KEY", version: 2, value: "current-value" },
    {
      name: "DATABASE_URL",
      version: 1,
      value: "postgresql://postgres:p%40ss%2Fword@10.96.16.2:5432/postgres",
    },
  ]);

  const onlyLinked = await bundleFor(
    replicaSecretsWith({
      store: createInMemoryStore(),
      keys,
      deliveryKeyOf: () => Effect.succeed(publicKey),
      linkedFor,
    }),
  );
  if (onlyLinked._tag !== "Success" || onlyLinked.success === undefined)
    throw new Error("no bundle");
  expect(
    (await openDelivery(pair.privateKey, onlyLinked.success)).map((item) => item.name),
  ).toEqual(["DATABASE_URL"]);

  const store = await storeWithSecret();
  const own = await createSecretVersion(
    [],
    dek,
    new TextEncoder().encode("postgresql://mine"),
    secretBinding(scope, "DATABASE_URL"),
  );
  await store.secrets.put({ ...scope, name: "DATABASE_URL", deleted: false, versions: [own] });
  const mine = await bundleFor(
    replicaSecretsWith({ store, keys, deliveryKeyOf: () => Effect.succeed(publicKey), linkedFor }),
  );
  if (mine._tag !== "Success" || mine.success === undefined) throw new Error("no bundle");
  const opened = await openDelivery(pair.privateKey, mine.success);
  expect(opened.find((item) => item.name === "DATABASE_URL")?.value).toBe("postgresql://mine");
});
