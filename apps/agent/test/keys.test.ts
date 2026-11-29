import { expect, test } from "bun:test";
import { Effect } from "effect";
import { DELIVERY_KEY_NAME, pemOfSpki, provisionKeyPair } from "@/exec/keys";
import type { SealVault } from "@/exec/seal";
import { fakeVault } from "./support/fake-seal";

// The vault is in memory; WebCrypto is real, so the keys are real P-256 keys.
const run = <A>(
  program: Effect.Effect<A, unknown, SealVault>,
  vault: ReturnType<typeof fakeVault>,
) => Effect.runPromise(program.pipe(Effect.provide(vault.layer)));

test("the first provision makes a P-256 delivery key, seals it, and gives the raw public point", async () => {
  const vault = fakeVault();
  const pair = await run(provisionKeyPair(DELIVERY_KEY_NAME, "ECDH"), vault);
  // A raw uncompressed point is 65 bytes starting with 0x04: base64 of that is 88 characters with one "=".
  expect(pair.publicRaw).toMatch(/^[A-Za-z0-9+/]{87}=$/);
  expect(new Uint8Array(Uint8Array.fromBase64(pair.publicRaw))[0]).toBe(0x04);
  expect(vault.values.has(DELIVERY_KEY_NAME)).toBe(true);
  // The sealed copy holds the private key, so it is never the public form alone.
  const sealed = JSON.parse(vault.values.get(DELIVERY_KEY_NAME) ?? "{}");
  expect(Object.keys(sealed).sort()).toEqual(["pkcs8", "raw", "spki"]);
});

test("the second provision reopens the same key instead of making a new one", async () => {
  const vault = fakeVault();
  const first = await run(provisionKeyPair(DELIVERY_KEY_NAME, "ECDH"), vault);
  const sealedFirst = vault.values.get(DELIVERY_KEY_NAME);
  const second = await run(provisionKeyPair(DELIVERY_KEY_NAME, "ECDH"), vault);
  expect(second.publicRaw).toBe(first.publicRaw);
  expect(vault.values.get(DELIVERY_KEY_NAME)).toBe(sealedFirst);
});

test("an ECDSA identity key comes out as a PEM public key for the CSR", async () => {
  const vault = fakeVault();
  const pair = await run(provisionKeyPair("identity-key", "ECDSA"), vault);
  expect(pair.publicPem.startsWith("-----BEGIN PUBLIC KEY-----\n")).toBe(true);
  expect(pair.publicPem.endsWith("-----END PUBLIC KEY-----\n")).toBe(true);
});

test("a damaged sealed key is refused with a fix, not replaced silently", async () => {
  const vault = fakeVault({ [DELIVERY_KEY_NAME]: "not json" });
  const refused = await Effect.runPromise(
    provisionKeyPair(DELIVERY_KEY_NAME, "ECDH").pipe(
      Effect.match({ onFailure: (error) => error, onSuccess: () => "ok" }),
      Effect.provide(vault.layer),
    ),
  );
  expect(refused).toMatchObject({ kind: "key-invalid" });
  expect(vault.values.get(DELIVERY_KEY_NAME)).toBe("not json");
});

test("a damaged sealed key is refused with its path and error kind, never the value it quotes", async () => {
  const vault = fakeVault({ [DELIVERY_KEY_NAME]: '{"pkcs8": S3CRETTOKEN9Q }' });
  const refused = await run(provisionKeyPair(DELIVERY_KEY_NAME, "ECDH").pipe(Effect.flip), vault);
  expect(refused).toMatchObject({ kind: "key-invalid" });
  expect(refused.cause).toContain("/var/lib/scalia-exec/sealed/delivery-key.sealed");
  expect(refused.cause).toContain("does not decode (SyntaxError)");
  expect(JSON.stringify(refused)).not.toContain("S3CRETTOKEN9Q");
});

test("pemOfSpki wraps the body at 64 characters", () => {
  const pem = pemOfSpki("A".repeat(130));
  const lines = pem.split("\n");
  expect(lines[1]?.length).toBe(64);
  expect(lines[2]?.length).toBe(64);
  expect(lines[3]?.length).toBe(2);
});
