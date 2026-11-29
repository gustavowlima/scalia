// The database side of managed database provisioning (databases/provision.ts): the rows it reads and writes beyond the store's
// record, which carries neither the VM nor the address. A database failure is a defect (orDie), like deploy/replica-rows.ts.
import { and, eq } from "drizzle-orm";
import { Context, Effect, Layer } from "effect";
import { makePanelDrizzle } from "@/db/client";
import { managedDatabase } from "@/db/schema";

export type DatabasePlacement = {
  readonly vmId: string | null;
  readonly ip: string | null;
  readonly status: string;
};

export class DatabaseRows extends Context.Service<
  DatabaseRows,
  {
    // The databases database.create recorded and nothing has provisioned yet.
    readonly pending: Effect.Effect<ReadonlyArray<string>>;
    readonly placement: (databaseId: string) => Effect.Effect<DatabasePlacement | undefined>;
    // Records the VM and the address once, while the database is still creating: a placement is never repeated.
    readonly place: (databaseId: string, vmId: string, ip: string) => Effect.Effect<void>;
    readonly setStatus: (databaseId: string, status: "ready" | "failed") => Effect.Effect<void>;
  }
>()("api/databases/DatabaseRows") {}

export const databaseRowsPostgres = Layer.effect(
  DatabaseRows,
  Effect.gen(function* () {
    const db = yield* makePanelDrizzle;
    return DatabaseRows.of({
      pending: db
        .select({ id: managedDatabase.id })
        .from(managedDatabase)
        .where(eq(managedDatabase.status, "creating"))
        .pipe(
          Effect.orDie,
          Effect.map((rows) => rows.map((row) => row.id)),
        ),
      placement: (databaseId) =>
        db
          .select({
            vmId: managedDatabase.vmId,
            ip: managedDatabase.ip,
            status: managedDatabase.status,
          })
          .from(managedDatabase)
          .where(eq(managedDatabase.id, databaseId))
          .pipe(
            Effect.orDie,
            Effect.map((rows) => rows[0]),
          ),
      place: (databaseId, vmId, ip) =>
        db
          .update(managedDatabase)
          .set({ vmId, ip, updatedAt: new Date() })
          .where(and(eq(managedDatabase.id, databaseId), eq(managedDatabase.status, "creating")))
          .pipe(Effect.orDie, Effect.asVoid),
      setStatus: (databaseId, status) =>
        db
          .update(managedDatabase)
          .set({ status, updatedAt: new Date() })
          .where(eq(managedDatabase.id, databaseId))
          .pipe(Effect.orDie, Effect.asVoid),
    });
  }),
);
