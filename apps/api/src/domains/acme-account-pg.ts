// Postgres adapter for the ACME account key (T084). The row holds the sealed key and the DEK wrapped under the KEK, keyed by
// the directory URL. The primary key makes saveOnce a single insert that either writes or does nothing. A row whose
// wrapped_dek is missing or malformed is returned with wrappedDek null: ensureAccountKey refuses it with a fix.
import { eq } from "drizzle-orm";
import { Effect, Layer, Schema } from "effect";
import { makePanelDrizzle, PanelDbLive } from "@/db/client";
import * as schema from "@/db/schema";
import { type AccountStoreShape, AcmeAccountStore, SealedValue } from "@/domains/acme-account";

export const makeAcmeAccountStore = (
  db: Effect.Success<typeof makePanelDrizzle>,
): AccountStoreShape => ({
  load: (directoryUrl) =>
    Effect.gen(function* () {
      const rows = yield* db
        .select()
        .from(schema.acmeAccount)
        .where(eq(schema.acmeAccount.directoryUrl, directoryUrl))
        .limit(1);
      const [row] = rows;
      if (row === undefined) return null;
      // The jsonb column is decoded, not cast: a value that is not a Sealed record is treated as no usable DEK.
      const wrappedDek = Schema.is(SealedValue)(row.wrappedDek) ? row.wrappedDek : null;
      return { sealed: { ciphertext: row.ciphertext, nonce: row.nonce }, wrappedDek };
    }).pipe(Effect.orDie),

  saveOnce: (directoryUrl, account) =>
    db
      .insert(schema.acmeAccount)
      .values({
        directoryUrl,
        ciphertext: account.sealed.ciphertext,
        nonce: account.sealed.nonce,
        wrappedDek: account.wrappedDek,
      })
      .onConflictDoNothing({ target: schema.acmeAccount.directoryUrl })
      .returning({ directoryUrl: schema.acmeAccount.directoryUrl })
      .pipe(
        Effect.map((rows) => rows.length > 0),
        Effect.orDie,
      ),
});

export const AcmeAccountPgLive = Layer.effect(
  AcmeAccountStore,
  Effect.map(makePanelDrizzle, (db) => makeAcmeAccountStore(db)),
).pipe(Layer.provide(PanelDbLive));
