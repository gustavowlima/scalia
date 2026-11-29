// VM key pairs (T056, FR-060, ADR-019). Two P-256 pairs are made on the VM at first boot: the delivery key, which the
// panel seals secret bundles to (ECDH, packages/delivery), and the identity key, whose public half goes into the CSR
// (ECDSA). The private halves are sealed in the vault and reopened from there; they never leave the VM and never reach
// a log. The public halves are returned in the forms the panel reads: raw base64 for the delivery key, PEM for the CSR.

import { Effect, Schema } from "effect";
import { SealVault, undecodedCause } from "@/exec/seal";
import type { Refusal } from "@/reconcile/types";
import { fail, message } from "@/reconcile/types";

export const DELIVERY_KEY_NAME = "delivery-key";
export const IDENTITY_KEY_NAME = "identity-key";

export type KeyRefusal = Refusal<"vault" | "key-invalid" | "key-crypto">;

// What the vault holds for one pair: the PKCS#8 private key and the SPKI and raw public forms, all base64.
const StoredPair = Schema.Struct({
  pkcs8: Schema.String,
  spki: Schema.String,
  raw: Schema.String,
});

export type KeyPair = {
  readonly privateKey: CryptoKey;
  // Raw uncompressed P-256 point, base64 (the delivery key form).
  readonly publicRaw: string;
  // SubjectPublicKeyInfo as a PEM block (the CSR form).
  readonly publicPem: string;
};

const CURVE = { name: "ECDSA", namedCurve: "P-256" } as const;

const toBase64 = (bytes: ArrayBuffer): string => new Uint8Array(bytes).toBase64();

// The PEM body is the SPKI in base64, wrapped at 64 characters as PEM requires.
export const pemOfSpki = (spkiBase64: string): string => {
  const body = spkiBase64.match(/.{1,64}/g)?.join("\n") ?? "";
  return `-----BEGIN PUBLIC KEY-----\n${body}\n-----END PUBLIC KEY-----\n`;
};

const importPrivate = (
  pkcs8: string,
  algorithm: "ECDH" | "ECDSA",
): Effect.Effect<CryptoKey, KeyRefusal> =>
  Effect.tryPromise({
    try: () =>
      crypto.subtle.importKey(
        "pkcs8",
        Uint8Array.fromBase64(pkcs8),
        algorithm === "ECDH" ? { name: "ECDH", namedCurve: "P-256" } : CURVE,
        false,
        algorithm === "ECDH" ? ["deriveBits"] : ["sign"],
      ),
    catch: (error) =>
      fail(
        "key-invalid",
        `the sealed ${algorithm} key does not import: ${message(error)}`,
        "the sealed key is damaged; provision the VM keys again and re-register",
      ).error,
  });

// Opens the pair from the vault, or makes one and seals it. The key is returned imported as non-extractable.
export const provisionKeyPair = (
  name: string,
  algorithm: "ECDH" | "ECDSA",
): Effect.Effect<KeyPair, KeyRefusal, SealVault> =>
  Effect.gen(function* () {
    const vault = yield* SealVault;
    const present = yield* vault
      .exists(name)
      .pipe(Effect.mapError((error) => fail("vault", error.cause, error.fix).error));
    const stored = present
      ? yield* vault.open(name).pipe(
          Effect.mapError((error) => fail("vault", error.cause, error.fix).error),
          Effect.flatMap((text) =>
            Effect.try({
              try: () => Schema.decodeUnknownSync(StoredPair)(JSON.parse(text)),
              catch: (error) =>
                fail(
                  "key-invalid",
                  undecodedCause(name, error),
                  "the sealed key is damaged; provision the VM keys again and re-register",
                ).error,
            }),
          ),
        )
      : yield* generate(name, algorithm);
    const privateKey = yield* importPrivate(stored.pkcs8, algorithm);
    return { privateKey, publicRaw: stored.raw, publicPem: pemOfSpki(stored.spki) };
  });

// Makes a pair and seals it. Export needs an extractable key; the stored form is then the only copy.
const generate = (
  name: string,
  algorithm: "ECDH" | "ECDSA",
): Effect.Effect<typeof StoredPair.Type, KeyRefusal, SealVault> =>
  Effect.gen(function* () {
    const vault = yield* SealVault;
    const pair = yield* Effect.tryPromise({
      try: async () => {
        const usages: Array<"deriveBits" | "sign"> =
          algorithm === "ECDH" ? ["deriveBits"] : ["sign"];
        const keys = await crypto.subtle.generateKey(
          algorithm === "ECDH" ? { name: "ECDH", namedCurve: "P-256" } : CURVE,
          true,
          usages,
        );
        const [pkcs8, spki, raw] = await Promise.all([
          crypto.subtle.exportKey("pkcs8", keys.privateKey),
          crypto.subtle.exportKey("spki", keys.publicKey),
          crypto.subtle.exportKey("raw", keys.publicKey),
        ]);
        return { pkcs8: toBase64(pkcs8), spki: toBase64(spki), raw: toBase64(raw) };
      },
      catch: (error) =>
        fail(
          "key-crypto",
          `could not generate the ${name} key: ${message(error)}`,
          "check that the runtime supports WebCrypto P-256",
        ).error,
    });
    yield* vault
      .seal(name, JSON.stringify(pair))
      .pipe(Effect.mapError((error) => fail("vault", error.cause, error.fix).error));
    return pair;
  });

// The identity private key as PKCS#8 base64, for the client certificate of the panel link (ADR-022). It is opened from
// the vault on each request and never written in plain text. Refused when the VM has no identity key yet.
export const identityPrivateKey: Effect.Effect<string, KeyRefusal, SealVault> = Effect.gen(
  function* () {
    const vault = yield* SealVault;
    const present = yield* vault
      .exists(IDENTITY_KEY_NAME)
      .pipe(Effect.mapError((error) => fail("vault", error.cause, error.fix).error));
    if (!present)
      return yield* Effect.fail(
        fail(
          "vault",
          `no sealed ${IDENTITY_KEY_NAME} on this VM`,
          "the VM has no identity yet: agent-net makes the keys when it registers (set SCALIA_REGISTRATION_TOKEN)",
        ).error,
      );
    const text = yield* vault
      .open(IDENTITY_KEY_NAME)
      .pipe(Effect.mapError((error) => fail("vault", error.cause, error.fix).error));
    const stored = yield* Effect.try({
      try: () => Schema.decodeUnknownSync(StoredPair)(JSON.parse(text)),
      catch: (error) =>
        fail(
          "key-invalid",
          undecodedCause(IDENTITY_KEY_NAME, error),
          "the sealed key is damaged; provision the VM keys again and re-register",
        ).error,
    });
    return stored.pkcs8;
  },
);
