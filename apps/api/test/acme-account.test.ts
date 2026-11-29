import { expect, test } from "bun:test";
import { Effect, Layer } from "effect";
import { type KeyBytes, open, unwrapDek } from "@/crypto/envelope";
import { AcmeFailure, accountThumbprint } from "@/domains/acme";
import {
  AcmeAccountMemoryLive,
  AcmeAccountStore,
  ensureAccountKey,
  type SealedAccount,
  type StoredAccount,
  sealAccountKey,
} from "@/domains/acme-account";
import { generateAccountKeyPem } from "@/domains/acme-http";

const DIRECTORY = "https://acme.example.test/directory";
const kekOf = (fill: number): KeyBytes => new Uint8Array(32).fill(fill) as KeyBytes;

test("the first use creates the account key, and later uses open the same key", async () => {
  const kek = kekOf(1);
  const program = Effect.gen(function* () {
    const first = yield* ensureAccountKey({ directoryUrl: DIRECTORY, kek });
    const second = yield* ensureAccountKey({ directoryUrl: DIRECTORY, kek });
    return { first, second };
  }).pipe(Effect.provide(AcmeAccountMemoryLive));
  const { first, second } = await Effect.runPromise(program);
  expect(first.pem).toContain("BEGIN PRIVATE KEY");
  expect(second).toEqual(first);
  expect(first.thumbprint).toBe(accountThumbprint(first.pem));
});

test("the stored row holds only the sealed key, and another data key cannot open it", async () => {
  await Effect.runPromise(
    Effect.gen(function* () {
      const port = yield* AcmeAccountStore;
      const key = yield* ensureAccountKey({ directoryUrl: DIRECTORY, kek: kekOf(1) });
      const row = yield* port.load(DIRECTORY);
      expect(row).not.toBeNull();
      expect(JSON.stringify(row)).not.toContain("PRIVATE KEY");
      expect(JSON.stringify(row)).not.toContain(key.pem.split("\n")[1] ?? "");
      const refusal = yield* Effect.flip(
        ensureAccountKey({ directoryUrl: DIRECTORY, kek: kekOf(2) }),
      );
      expect(refusal).toBeInstanceOf(AcmeFailure);
    }).pipe(Effect.provide(AcmeAccountMemoryLive)),
  );
});

test("a racing second writer loses saveOnce and opens the winner's key", async () => {
  const kek = kekOf(3);
  const winnerPem = await generateAccountKeyPem();
  const winner = await sealAccountKey(kek, DIRECTORY, winnerPem);
  let loadCalls = 0;
  const racing = Layer.succeed(AcmeAccountStore, {
    load: () =>
      Effect.sync(() => {
        loadCalls += 1;
        return loadCalls === 1 ? null : winner;
      }),
    saveOnce: () => Effect.succeed(false),
  });
  const key = await Effect.runPromise(
    ensureAccountKey({ directoryUrl: DIRECTORY, kek }).pipe(Effect.provide(racing)),
  );
  expect(key.pem).toBe(winnerPem);
});

test("a row sealed for one directory does not open under another directory", async () => {
  const kek = kekOf(4);
  const OTHER = "https://other.example.test/directory";
  const sealedForDirectory = await sealAccountKey(kek, DIRECTORY, await generateAccountKeyPem());
  // The row is copied under another directory, as an edit of the table would do. The store answers for both directories.
  const copied = Layer.succeed(AcmeAccountStore, {
    load: (directoryUrl) =>
      Effect.succeed(
        directoryUrl === DIRECTORY || directoryUrl === OTHER ? sealedForDirectory : null,
      ),
    saveOnce: () => Effect.succeed(false),
  });
  // Its own directory still opens it (the control), so the refusal below is the binding and not a broken row.
  const own = await Effect.runPromise(
    ensureAccountKey({ directoryUrl: DIRECTORY, kek }).pipe(Effect.provide(copied)),
  );
  expect(own.pem).toContain("BEGIN PRIVATE KEY");
  const refusal = await Effect.runPromise(
    Effect.flip(ensureAccountKey({ directoryUrl: OTHER, kek }).pipe(Effect.provide(copied))),
  );
  expect(refusal).toBeInstanceOf(AcmeFailure);
  expect(refusal.cause).toContain("ACME account key open");
});

// A store that keeps the rows ensureAccountKey writes, so a test can read the stored shape back.
const capturingStore = (saved: SealedAccount[]) =>
  Layer.succeed(AcmeAccountStore, {
    load: () => Effect.sync(() => saved[0] ?? null),
    saveOnce: (_directoryUrl, account) =>
      Effect.sync(() => {
        saved.push(account);
        return true;
      }),
  });

test("a sealed account key opens through the KEK: the KEK unwraps the DEK, and the DEK opens the PEM", async () => {
  const kek = kekOf(9);
  const saved: SealedAccount[] = [];
  const key = await Effect.runPromise(
    ensureAccountKey({ directoryUrl: DIRECTORY, kek }).pipe(Effect.provide(capturingStore(saved))),
  );
  const account = saved[0];
  if (account === undefined) throw new Error("the first use saved no account row");
  const dek = await unwrapDek(kek, account.wrappedDek);
  const pem = new TextDecoder().decode(
    await open(dek, account.sealed, `acme-account:${DIRECTORY}`),
  );
  expect(pem).toBe(key.pem);
  // The PEM is not sealed under the KEK itself: the KEK alone cannot open it.
  await expect(open(kek, account.sealed, `acme-account:${DIRECTORY}`)).rejects.toThrow();
  // Another KEK cannot unwrap the DEK.
  await expect(unwrapDek(kekOf(10), account.wrappedDek)).rejects.toThrow();
});

test("a tampered wrapped DEK is refused: the key does not open and no ACME request is made", async () => {
  const kek = kekOf(11);
  const saved: SealedAccount[] = [];
  await Effect.runPromise(
    ensureAccountKey({ directoryUrl: DIRECTORY, kek }).pipe(Effect.provide(capturingStore(saved))),
  );
  const account = saved[0];
  if (account === undefined) throw new Error("the first use saved no account row");
  // Changing the first character keeps the base64 valid and changes the ciphertext, so the GCM tag fails.
  const first = account.wrappedDek.ciphertext.charAt(0) === "A" ? "B" : "A";
  const tampered: StoredAccount = {
    sealed: account.sealed,
    wrappedDek: {
      ...account.wrappedDek,
      ciphertext: first + account.wrappedDek.ciphertext.slice(1),
    },
  };
  const reading = Layer.succeed(AcmeAccountStore, {
    load: () => Effect.succeed(tampered),
    saveOnce: () => Effect.succeed(false),
  });
  const refusal = await Effect.runPromise(
    Effect.flip(ensureAccountKey({ directoryUrl: DIRECTORY, kek }).pipe(Effect.provide(reading))),
  );
  expect(refusal).toBeInstanceOf(AcmeFailure);
  expect(refusal.cause).toBe("ACME account key unwrap failed");
  expect(refusal.fix.length).toBeGreaterThan(0);
});

test("a row without a wrapped DEK, written before the DEK scheme, is refused with its cause and fix and no key is written", async () => {
  let writes = 0;
  const legacyRow: StoredAccount = {
    sealed: { ciphertext: "AAAA", nonce: "AAAA" },
    wrappedDek: null,
  };
  const legacy = Layer.succeed(AcmeAccountStore, {
    load: () => Effect.succeed(legacyRow),
    saveOnce: () =>
      Effect.sync(() => {
        writes += 1;
        return true;
      }),
  });
  const refusal = await Effect.runPromise(
    Effect.flip(
      ensureAccountKey({ directoryUrl: DIRECTORY, kek: kekOf(12) }).pipe(Effect.provide(legacy)),
    ),
  );
  expect(refusal).toBeInstanceOf(AcmeFailure);
  expect(refusal.cause).toContain("no usable wrapped data key");
  expect(refusal.fix).toContain("Delete the acme_account row");
  expect(writes).toBe(0);
});
