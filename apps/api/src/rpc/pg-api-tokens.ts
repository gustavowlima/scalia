// The API tokens of the Postgres store (split out of pg-store.ts, which is over the file-size limit). Only the hash is written;
// the plain token never reaches the store, and no handler returns the hash. A create request's idempotencyKey is recorded, so a
// repeat is refused (bug api-token-idempotency).
import { eq } from "drizzle-orm";
import type { Effect } from "effect";
import type { makePanelDrizzle } from "@/db/client";
import * as schema from "@/db/schema";
import { dbScopeType, storeScopeType } from "@/rpc/pg-scope";
import type { ApiTokenRecord, Store } from "@/rpc/store";

type Db = Effect.Success<typeof makePanelDrizzle>;
type Run = <A>(use: (db: Db) => Effect.Effect<A, unknown>) => Promise<A>;

const tokenRecordOf = (row: typeof schema.apiToken.$inferSelect): ApiTokenRecord => ({
  id: row.id,
  name: row.name,
  scope: { scopeType: storeScopeType(row.scopeType), scopeId: row.scopeId },
  role: row.role,
  tokenHash: row.hash,
  expiresAt: row.expiresAt.toISOString(),
  ...(row.revokedAt === null ? {} : { revokedAt: row.revokedAt.toISOString() }),
  ...(row.ownerUserId === null ? {} : { ownerUserId: row.ownerUserId }),
  ...(row.idempotencyKey === null ? {} : { idempotencyKey: row.idempotencyKey }),
});

export const apiTokensOf = (run: Run): Store["apiTokens"] => ({
  // Revoked tokens are listed too (shown as inactive, FR-030); the hash never leaves the store.
  list: async () => (await run((db) => db.select().from(schema.apiToken))).map(tokenRecordOf),
  get: async (id) => {
    const [row] = await run((db) =>
      db.select().from(schema.apiToken).where(eq(schema.apiToken.id, id)).limit(1),
    );
    return row === undefined ? undefined : tokenRecordOf(row);
  },
  byHash: async (tokenHash) => {
    const [row] = await run((db) =>
      db.select().from(schema.apiToken).where(eq(schema.apiToken.hash, tokenHash)).limit(1),
    );
    return row === undefined ? undefined : tokenRecordOf(row);
  },
  byIdempotencyKey: async (key) => {
    const [row] = await run((db) =>
      db.select().from(schema.apiToken).where(eq(schema.apiToken.idempotencyKey, key)).limit(1),
    );
    return row === undefined ? undefined : tokenRecordOf(row);
  },
  revoke: async (id, revokedAt) => {
    await run((db) =>
      db
        .update(schema.apiToken)
        .set({ revokedAt: new Date(revokedAt) })
        .where(eq(schema.apiToken.id, id)),
    );
  },
  insert: async (record) => {
    await run((db) =>
      db
        .insert(schema.apiToken)
        .values({
          id: record.id,
          name: record.name,
          hash: record.tokenHash,
          scopeType: dbScopeType(record.scope.scopeType),
          scopeId: record.scope.scopeId,
          role: record.role,
          expiresAt: new Date(record.expiresAt),
          ownerUserId: record.ownerUserId ?? null,
          idempotencyKey: record.idempotencyKey ?? null,
        })
        .onConflictDoNothing({ target: schema.apiToken.id }),
    );
  },
});
