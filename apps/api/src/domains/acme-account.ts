// The panel's ACME account key (T084): created on first use and stored sealed. The key is sealed under its own data key
// (DEK), and the DEK is wrapped under the KEK (crypto/envelope.ts): the same scheme as the certificate in acme.ts. The
// KEK never seals the PEM directly. The store is a port (AcmeAccountStore): the Postgres adapter is domains/acme-account-pg.ts
// and the in-memory one is below. A row is written once; when two requests race, the loser opens the winner's key.
import { Context, Effect, Layer, Schema } from "effect";
import {
  generateKey,
  type KeyBytes,
  open,
  type Sealed,
  seal,
  unwrapDek,
  wrapDek,
} from "@/crypto/envelope";
import { AcmeFailure, accountThumbprint, onHost } from "@/domains/acme";
import { generateAccountKeyPem } from "@/domains/acme-http";

// The stored shape of a sealed key: the PEM sealed under the DEK, and the DEK wrapped under the KEK.
export type SealedAccount = { readonly sealed: Sealed; readonly wrappedDek: Sealed };

// What the store returns. wrappedDek is null when the row has no usable wrapped DEK: a row written before the DEK scheme
// (or a corrupt one). ensureAccountKey refuses such a row; the store does not decide that.
export type StoredAccount = { readonly sealed: Sealed; readonly wrappedDek: Sealed | null };

export type AccountStoreShape = {
  readonly load: (directoryUrl: string) => Effect.Effect<StoredAccount | null>;
  // Writes the sealed key unless the directory already has one. Resolves false when it did not write.
  readonly saveOnce: (directoryUrl: string, account: SealedAccount) => Effect.Effect<boolean>;
};

export class AcmeAccountStore extends Context.Service<AcmeAccountStore, AccountStoreShape>()(
  "api/domains/AcmeAccountStore",
) {}

export type AccountKey = { readonly pem: string; readonly thumbprint: string };

// Checks a stored Sealed value before it is used: a jsonb column is not trusted to have the shape.
export const SealedValue = Schema.Struct({ ciphertext: Schema.String, nonce: Schema.String });

// The additional data binds a sealed key to its directory: a row copied under another directory does not open.
const bindingOf = (directoryUrl: string): string => `acme-account:${directoryUrl}`;

// Seals a new account key under a fresh DEK, and wraps that DEK under the KEK. The DEK is never stored unwrapped.
export const sealAccountKey = async (
  kek: KeyBytes,
  directoryUrl: string,
  pem: string,
): Promise<SealedAccount> => {
  const dek = generateKey();
  const sealed = await seal(dek, new TextEncoder().encode(pem), bindingOf(directoryUrl));
  return { sealed, wrappedDek: await wrapDek(kek, dek) };
};

// The account key from its PEM: the thumbprint is computed here, so a stored key that is not EC P-256 is refused.
const keyOf = (pem: string): Effect.Effect<AccountKey, AcmeFailure> =>
  Effect.try({
    try: () => ({ pem, thumbprint: accountThumbprint(pem) }),
    catch: () =>
      new AcmeFailure({
        cause: "the ACME account key is not an EC P-256 key",
        fix: "Remove the acme_account row for this directory so a new key is created, then retry the renewal",
      }),
  });

// A row without a usable wrapped DEK predates the DEK scheme. It is refused, not guessed at: the DEK cannot be recovered
// from the row, and a new key is the operator's decision.
const refuseUnwrapped = (directoryUrl: string) =>
  new AcmeFailure({
    cause: `the stored ACME account key for ${directoryUrl} has no usable wrapped data key`,
    fix: "Delete the acme_account row for this directory so the next run creates a new ACME account key, then retry the renewal",
  });

const openStored = (
  kek: KeyBytes,
  directoryUrl: string,
  stored: StoredAccount,
): Effect.Effect<AccountKey, AcmeFailure> =>
  Effect.gen(function* () {
    const wrappedDek = stored.wrappedDek;
    if (wrappedDek === null) return yield* refuseUnwrapped(directoryUrl);
    const dek = yield* onHost(() => unwrapDek(kek, wrappedDek), "ACME account key unwrap");
    const bytes = yield* onHost(
      () => open(dek, stored.sealed, bindingOf(directoryUrl)),
      "ACME account key open",
    );
    return yield* keyOf(new TextDecoder().decode(bytes));
  });

// The account key for one directory: opened when stored, created and sealed on first use.
export const ensureAccountKey = (input: {
  readonly directoryUrl: string;
  readonly kek: KeyBytes;
}): Effect.Effect<AccountKey, AcmeFailure, AcmeAccountStore> =>
  Effect.gen(function* () {
    const store = yield* AcmeAccountStore;
    const stored = yield* store.load(input.directoryUrl);
    if (stored !== null) return yield* openStored(input.kek, input.directoryUrl, stored);
    const pem = yield* onHost(() => generateAccountKeyPem(), "ACME account key generation");
    const account = yield* onHost(
      () => sealAccountKey(input.kek, input.directoryUrl, pem),
      "ACME account key seal",
    );
    const written = yield* store.saveOnce(input.directoryUrl, account);
    if (written) return yield* keyOf(pem);
    const winner = yield* store.load(input.directoryUrl);
    if (winner === null)
      return yield* Effect.fail(
        new AcmeFailure({
          cause: "the ACME account row was written by another request and is now missing",
          fix: "Retry the renewal",
        }),
      );
    return yield* openStored(input.kek, input.directoryUrl, winner);
  });

// In-memory adapter: the tests and the in-memory mode.
export const AcmeAccountMemoryLive = Layer.sync(AcmeAccountStore, () => {
  const rows = new Map<string, SealedAccount>();
  return {
    load: (directoryUrl) => Effect.sync(() => rows.get(directoryUrl) ?? null),
    saveOnce: (directoryUrl, account) =>
      Effect.sync(() => {
        if (rows.has(directoryUrl)) return false;
        rows.set(directoryUrl, account);
        return true;
      }),
  };
});
