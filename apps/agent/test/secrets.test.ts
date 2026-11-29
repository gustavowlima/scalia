import { expect, test } from "bun:test";
import { renderReplicaUnit, ValidationError } from "@scalia/contracts";
import type { DeliverableSecret, DeliveryBundle } from "@scalia/delivery";
import { deliverToVm, seal, versionAad } from "@scalia/delivery";
import { Effect } from "effect";
import { Redactor } from "@/exec/redact";
import { deliverSecrets, openForVm, redactionListFor, restoreSecrets } from "@/exec/secrets";
import { fakeHost } from "./support/fake-host";

const bytes = (s: string) => new TextEncoder().encode(s);

const dek = () => crypto.getRandomValues(new Uint8Array(new ArrayBuffer(32)));

const vmKeyPair = () =>
  crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, ["deriveBits"]);

const publicKeyBase64 = async (pair: CryptoKeyPair) =>
  new Uint8Array(await crypto.subtle.exportKey("raw", pair.publicKey)).toBase64();

const secretVersion = async (
  key: Uint8Array<ArrayBuffer>,
  name: string,
  version: number,
  value: string,
): Promise<DeliverableSecret> => {
  const binding = `svc/prod/${name}`;
  return {
    name,
    version,
    binding,
    sealed: await seal(key, bytes(value), versionAad(binding, version)),
  };
};

test("a bundle delivered by the API side opens on the VM with the matching key", async () => {
  const key = dek();
  const vm = await vmKeyPair();
  const secrets = [
    await secretVersion(key, "DB_URL", 3, "postgres://user:hunter2@db/app"),
    await secretVersion(key, "SHORT", 1, "abc"),
  ];
  const bundle = await deliverToVm(await publicKeyBase64(vm), secrets, key);

  expect(await openForVm(vm.privateKey, bundle)).toEqual([
    { name: "DB_URL", version: 3, value: "postgres://user:hunter2@db/app" },
    { name: "SHORT", version: 1, value: "abc" },
  ]);
});

test("a wrong VM private key is refused with a typed error", async () => {
  const key = dek();
  const vm = await vmKeyPair();
  const bundle = await deliverToVm(
    await publicKeyBase64(vm),
    [await secretVersion(key, "API_KEY", 1, "sk-live-000000")],
    key,
  );

  const other = await vmKeyPair();
  const refused = openForVm(other.privateKey, bundle);
  await expect(refused).rejects.toBeInstanceOf(ValidationError);
  await expect(refused).rejects.toMatchObject({ field: "bundle" });
});

test("a bundle with one altered ciphertext byte is refused with a typed error", async () => {
  const key = dek();
  const vm = await vmKeyPair();
  const bundle = await deliverToVm(
    await publicKeyBase64(vm),
    [await secretVersion(key, "API_KEY", 1, "sk-live-000000")],
    key,
  );

  const [first, ...rest] = bundle.items;
  if (!first) throw new Error("the test bundle has no items");
  const ciphertext = Uint8Array.fromBase64(first.ciphertext);
  ciphertext[0] = (ciphertext[0] ?? 0) ^ 0x01;
  const tampered: DeliveryBundle = {
    ...bundle,
    items: [{ ...first, ciphertext: ciphertext.toBase64() }, ...rest],
  };
  await expect(openForVm(vm.privateKey, tampered)).rejects.toBeInstanceOf(ValidationError);
});

test("the redaction list keeps only values of at least 6 characters", async () => {
  const key = dek();
  const vm = await vmKeyPair();
  const bundle = await deliverToVm(
    await publicKeyBase64(vm),
    [
      await secretVersion(key, "A", 1, "short"),
      await secretVersion(key, "B", 1, "a-much-longer-value"),
      await secretVersion(key, "C", 1, "medium"),
      await secretVersion(key, "D", 1, "abc"),
    ],
    key,
  );

  const opened = await openForVm(vm.privateKey, bundle);
  expect(redactionListFor(opened)).toEqual(["a-much-longer-value", "medium"]);
});

// Delivery and restore over the fake host: the vault is a Map and the files are recorded, so the checks are on what the
// agent would seal and write.
const deliveryFor = async (name: string, value: string, uid = 10000) => {
  const key = dek();
  const vm = await vmKeyPair();
  const bundle = await deliverToVm(
    await publicKeyBase64(vm),
    [await secretVersion(key, name, 3, value)],
    key,
  );
  return { vm, bundle, uid };
};

test("delivery seals the unit's secrets once, writes each to /run/secrets owned 0400, and redacts the value", async () => {
  const { vm, bundle, uid } = await deliveryFor("DB_URL", "postgres://user:hunter2@db/app");
  const host = fakeHost();
  const redacted = await Effect.runPromise(
    Effect.gen(function* () {
      const dir = yield* deliverSecrets("api-1", uid, bundle, vm.privateKey);
      expect(dir).toBe("/run/scalia/secrets/api-1");
      const redactor = yield* Redactor;
      return yield* redactor.text("connecting to postgres://user:hunter2@db/app");
    }).pipe(Effect.provide(host.layer)),
  );
  expect(host.files).toEqual([
    ["/run/scalia/secrets/api-1/DB_URL", "postgres://user:hunter2@db/app"],
  ]);
  expect(host.modes.get("/run/scalia/secrets/api-1/DB_URL")).toBe(0o400);
  const index = JSON.parse(host.vault.get("secrets") ?? "{}");
  expect(index["api-1"]).toEqual({
    uid,
    secrets: [{ name: "DB_URL", version: 3, value: "postgres://user:hunter2@db/app" }],
  });
  expect(redacted).toBe("connecting to [REDACTED]");
});

test("a restore after a restart refills every unit from the sealed copy, without the panel", async () => {
  const sealed = JSON.stringify({
    "api-1": { uid: 10000, secrets: [{ name: "DB_URL", version: 3, value: "postgres://x" }] },
    "web-1": { uid: 10001, secrets: [] },
  });
  const host = fakeHost(undefined, {}, { secrets: sealed });
  const dirs = await Effect.runPromise(restoreSecrets.pipe(Effect.provide(host.layer)));
  expect(dirs).toEqual(["/run/scalia/secrets/api-1", "/run/scalia/secrets/web-1"]);
  expect(host.files).toEqual([["/run/scalia/secrets/api-1/DB_URL", "postgres://x"]]);
});

test("a restore with no sealed copy writes nothing", async () => {
  const host = fakeHost();
  const dirs = await Effect.runPromise(restoreSecrets.pipe(Effect.provide(host.layer)));
  expect(dirs).toEqual([]);
  expect(host.files).toEqual([]);
});

test("a damaged sealed copy is a vault refusal with a fix, and nothing is written", async () => {
  const host = fakeHost(undefined, {}, { secrets: "{not json" });
  const outcome = await Effect.runPromise(
    Effect.result(restoreSecrets).pipe(Effect.provide(host.layer)),
  );
  expect(outcome._tag).toBe("Failure");
  expect(host.files).toEqual([]);
});

test("a sealed index that does not decode is refused with its path and error kind, never the value it quotes", async () => {
  // A parser message can quote the text it failed on, and that text can be a secret value: the refusal must not carry it.
  const host = fakeHost(undefined, {}, { secrets: '{"api-1": S3CRETTOKEN9Q }' });
  const refusal = await Effect.runPromise(
    Effect.flip(restoreSecrets).pipe(Effect.provide(host.layer)),
  );
  expect(refusal).toMatchObject({ kind: "vault" });
  expect(refusal.cause).toContain("/var/lib/scalia-exec/sealed/secrets.sealed");
  expect(refusal.cause).toContain("does not decode (SyntaxError)");
  expect(JSON.stringify(refusal)).not.toContain("S3CRETTOKEN9Q");
  expect(host.files).toEqual([]);
});

test("a delivery that opens with the wrong VM key is refused and seals nothing", async () => {
  const { bundle } = await deliveryFor("DB_URL", "postgres://user:hunter2@db/app");
  const other = await vmKeyPair();
  const host = fakeHost();
  const outcome = await Effect.runPromise(
    Effect.result(deliverSecrets("api-1", 10000, bundle, other.privateKey)).pipe(
      Effect.provide(host.layer),
    ),
  );
  expect(outcome._tag).toBe("Failure");
  expect(host.vault.has("secrets")).toBe(false);
  expect(host.files).toEqual([]);
});

test("a delivery is refused for a root UID, a bad unit name or a secret name that is not a valid name", async () => {
  const { vm, bundle } = await deliveryFor("DB_URL", "postgres://user:hunter2@db/app");
  const lower = await deliveryFor("db_url", "postgres://user:hunter2@db/app");
  const cases = [
    () => deliverSecrets("api-1", 0, bundle, vm.privateKey),
    () => deliverSecrets("../api", 10000, bundle, vm.privateKey),
    () => deliverSecrets("api-1", 10000, lower.bundle, lower.vm.privateKey),
  ];
  for (const attempt of cases) {
    const host = fakeHost();
    const outcome = await Effect.runPromise(
      Effect.result(attempt()).pipe(Effect.provide(host.layer)),
    );
    expect(outcome._tag).toBe("Failure");
    expect(host.vault.has("secrets")).toBe(false);
  }
});

test("the Quadlet unit mounts the secrets directory read-only at /run/secrets, and refuses a path with dot segments", () => {
  const spec = {
    name: "api-1",
    image: `registry.internal/app@sha256:${"a".repeat(64)}`,
    ip: "10.96.0.34",
    network: "prod-app",
    memoryMb: 256,
    pidsLimit: 256,
    uid: 10000,
    command: ["sleep", "86400"],
    env: {},
  };
  expect(renderReplicaUnit({ ...spec, secretsDir: "/run/scalia/secrets/api-1" })).toContain(
    "Volume=/run/scalia/secrets/api-1:/run/secrets:ro,Z",
  );
  expect(renderReplicaUnit(spec)).not.toContain("/run/secrets");
  expect(() => renderReplicaUnit({ ...spec, secretsDir: "/run/scalia/../etc" })).toThrow();
  expect(() => renderReplicaUnit({ ...spec, secretsDir: "/run/x y" })).toThrow();
});
