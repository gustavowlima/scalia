import { expect, test } from "bun:test";
import { ValidationError } from "@scalia/contracts";
import type { DeliverableSecret } from "@/index";
import {
  deliverToVm,
  openDelivery,
  REDACTION_MIN_LENGTH,
  redactionValues,
  seal,
  versionAad,
} from "@/index";

const bytes = (s: string) => new TextEncoder().encode(s);

const dek = () => crypto.getRandomValues(new Uint8Array(new ArrayBuffer(32)));

const vmKeyPair = () =>
  crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, ["deriveBits"]);

const publicKeyBase64 = async (pair: CryptoKeyPair) =>
  new Uint8Array(await crypto.subtle.exportKey("raw", pair.publicKey)).toBase64();

const sealedVersion = async (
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

test("the AAD rule is binding and version joined by #v", () => {
  expect(versionAad("svc/prod/DB_URL", 7)).toBe("svc/prod/DB_URL#v7");
});

test("a bundle round-trips through the protocol and opens only with the matching key", async () => {
  const key = dek();
  const vm = await vmKeyPair();
  const bundle = await deliverToVm(
    await publicKeyBase64(vm),
    [await sealedVersion(key, "DB_URL", 2, "postgres://user:hunter2@db/app")],
    key,
  );

  expect(await openDelivery(vm.privateKey, bundle)).toEqual([
    { name: "DB_URL", version: 2, value: "postgres://user:hunter2@db/app" },
  ]);

  const other = await vmKeyPair();
  await expect(openDelivery(other.privateKey, bundle)).rejects.toBeInstanceOf(ValidationError);
});

test("a stored version presented under another version number is refused by the AAD check", async () => {
  const key = dek();
  const vm = await vmKeyPair();
  const sealed = await sealedVersion(key, "API_KEY", 1, "sk-live-000000");
  // The ciphertext was sealed for version 1 but is presented as version 2.
  const relabelled: DeliverableSecret = { ...sealed, version: 2 };

  await expect(deliverToVm(await publicKeyBase64(vm), [relabelled], key)).rejects.toBeInstanceOf(
    ValidationError,
  );
});

test("a malformed VM public key is refused with a typed error", async () => {
  await expect(deliverToVm("AAAA", [], dek())).rejects.toBeInstanceOf(ValidationError);
});

test("redaction keeps unique values of at least the minimum length, longest first", () => {
  expect(REDACTION_MIN_LENGTH).toBe(6);
  const list = redactionValues([
    { name: "A", version: 1, value: "abc" },
    { name: "B", version: 1, value: "medium" },
    { name: "C", version: 1, value: "a-much-longer-value" },
    { name: "D", version: 1, value: "medium" },
  ]);
  expect(list).toEqual(["a-much-longer-value", "medium"]);
});
