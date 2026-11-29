// The data key of each secret scope (ADR-019, T054): a DEK per (org | project | service), wrapped by the panel KEK and kept in
// scope_key. The first use of a scope makes and stores its key; later uses unwrap the newest version. Two first uses that
// race both insert version 1; the unique index keeps one and both read it back, so a scope never has two keys for a version.
import { and, desc, eq } from "drizzle-orm";
import { Effect } from "effect";
import { generateKey, type KeyBytes, unwrapDek, wrapDek } from "@/crypto/envelope";
import type { makePanelDrizzle } from "@/db/client";
import { scopeKey } from "@/db/schema";
import type { DataKey, SecretKeys } from "@/rpc/handlers";
import type { Scope } from "@/rpc/store";

type PanelDrizzle = Effect.Success<typeof makePanelDrizzle>;

// The KEK version the wraps are made with. Rotation (crypto/rotation.ts) rewraps every key to a newer version.
const KEK_VERSION = 1;

const newest = (db: PanelDrizzle, scope: Scope) =>
  db
    .select({ wrappedDek: scopeKey.wrappedDek })
    .from(scopeKey)
    .where(and(eq(scopeKey.scopeType, scope.scopeType), eq(scopeKey.scopeId, scope.scopeId)))
    .orderBy(desc(scopeKey.version))
    .limit(1)
    .pipe(Effect.map((rows) => rows[0]?.wrappedDek));

const keyOf = Effect.fnUntraced(function* (db: PanelDrizzle, kek: KeyBytes, scope: Scope) {
  const stored = yield* newest(db, scope);
  if (stored !== undefined) return stored;
  const wrapped = yield* Effect.promise(() => wrapDek(kek, generateKey()));
  yield* db
    .insert(scopeKey)
    .values({
      id: Bun.randomUUIDv7(),
      scopeType: scope.scopeType,
      scopeId: scope.scopeId,
      version: 1,
      wrappedDek: wrapped,
      kekVersion: KEK_VERSION,
    })
    .onConflictDoNothing();
  return yield* newest(db, scope);
});

// SecretKeys is a Promise port (the RPC handlers await it); the Effect runs inside it.
export const scopeKeysPostgres = (db: PanelDrizzle, kek: KeyBytes): SecretKeys => ({
  dataKey: (scope): Promise<DataKey> =>
    Effect.runPromise(
      keyOf(db, kek, scope).pipe(
        Effect.flatMap((wrapped) =>
          wrapped === undefined
            ? Effect.succeed<DataKey>({
                ok: false,
                cause: `the data key of ${scope.scopeType} ${scope.scopeId} was not stored`,
                fix: "Check that the panel database accepts writes, then try again",
              })
            : Effect.tryPromise(() => unwrapDek(kek, wrapped)).pipe(
                Effect.map((key): DataKey => ({ ok: true, key })),
                Effect.catch(() =>
                  Effect.succeed<DataKey>({
                    ok: false,
                    cause: `the data key of ${scope.scopeType} ${scope.scopeId} does not open with the panel KEK`,
                    fix: "Check that SCALIA_KEK_FILE is the KEK the keys were wrapped with; no secret was read or written",
                  }),
                ),
              ),
        ),
        Effect.catchDefect(() =>
          Effect.succeed<DataKey>({
            ok: false,
            cause: `the data key of ${scope.scopeType} ${scope.scopeId} could not be read from the panel database`,
            fix: "Check the panel database, then try again",
          }),
        ),
        Effect.orElseSucceed(
          (): DataKey => ({
            ok: false,
            cause: `the data key of ${scope.scopeType} ${scope.scopeId} could not be read from the panel database`,
            fix: "Check the panel database, then try again",
          }),
        ),
      ),
    ),
});
