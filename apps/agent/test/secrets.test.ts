import { expect, test } from "bun:test";
import { ValidationError } from "@scalia/contracts";
import type { DeliverableSecret, DeliveryBundle } from "@scalia/delivery";
import { deliverToVm, seal, versionAad } from "@scalia/delivery";
import { openForVm, redactionListFor } from "@/exec/secrets";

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
