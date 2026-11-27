import { expect, test } from "bun:test";
import { generateKey, open, seal, unwrapDek, wrapDek } from "@/crypto/envelope";

const text = (bytes: Uint8Array) => new TextDecoder().decode(bytes);
const bytes = (s: string) => new TextEncoder().encode(s);

test("seal then open returns the plaintext", async () => {
  const key = generateKey();
  expect(text(await open(key, await seal(key, bytes("s3cret"))))).toBe("s3cret");
});

test("a wrong key or a tampered ciphertext is rejected", async () => {
  const key = generateKey();
  const sealed = await seal(key, bytes("s3cret"));
  await expect(open(generateKey(), sealed)).rejects.toThrow();
  const tampered = {
    ...sealed,
    ciphertext: new TextEncoder().encode("xxxxxxxxxxxxxxxx").toBase64(),
  };
  await expect(open(key, tampered)).rejects.toThrow();
});

test("nonces are fresh for every seal", async () => {
  const key = generateKey();
  const a = await seal(key, bytes("same"));
  const b = await seal(key, bytes("same"));
  expect(a.nonce).not.toBe(b.nonce);
  expect(a.ciphertext).not.toBe(b.ciphertext);
});

test("a DEK wrapped by the KEK unwraps to the same key", async () => {
  const kek = generateKey();
  const dek = generateKey();
  expect(await unwrapDek(kek, await wrapDek(kek, dek))).toEqual(dek);
});

test("additional data binds the ciphertext: a different AAD fails to open", async () => {
  const key = generateKey();
  const sealed = await seal(key, bytes("v"), "svc/env/A#v1");
  expect(text(await open(key, sealed, "svc/env/A#v1"))).toBe("v");
  await expect(open(key, sealed, "svc/env/B#v1")).rejects.toThrow();
  await expect(open(key, sealed)).rejects.toThrow();
});
