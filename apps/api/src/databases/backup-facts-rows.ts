// The rows that keep the backup facts of a managed database (spec 005-database-backup-reliability). The store's DatabaseRecord carries
// neither the VM nor these writes, so this is a service of its own, like databases/database-rows.ts. A database failure is a defect
// (orDie).
import type { DatabaseBackupFacts } from "@scalia/contracts";
import { and, eq } from "drizzle-orm";
import { Context, Effect, Layer } from "effect";
import { applyBackupFacts } from "@/databases/backup-facts";
import { makePanelDrizzle } from "@/db/client";
import { managedDatabase } from "@/db/schema";

// The id of a database is a uuid; the contract only asks for a short id, so a different one is refused here, not left to the database.
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export class BackupFactsRows extends Context.Service<
  BackupFactsRows,
  {
    // Applies a report from `vmId` to its database, in one transaction with the row locked, so two reports at once never mix their
    // interval. False, with nothing written, when the database is not on that VM or does not exist (FR-010).
    readonly record: (
      vmId: string,
      facts: DatabaseBackupFacts,
      now: Date,
    ) => Effect.Effect<boolean>;
  }
>()("api/databases/BackupFactsRows") {}

export const backupFactsRowsPostgres = Layer.effect(
  BackupFactsRows,
  Effect.gen(function* () {
    const db = yield* makePanelDrizzle;
    return BackupFactsRows.of({
      record: (vmId, facts, now) =>
        UUID.test(facts.databaseId)
          ? db
              .transaction((tx) =>
                Effect.gen(function* () {
                  const [stored] = yield* tx
                    .select({
                      lastBackupAt: managedDatabase.lastBackupAt,
                      lastBackupType: managedDatabase.lastBackupType,
                      walGapFrom: managedDatabase.walGapFrom,
                      walGapTo: managedDatabase.walGapTo,
                    })
                    .from(managedDatabase)
                    .where(
                      and(eq(managedDatabase.id, facts.databaseId), eq(managedDatabase.vmId, vmId)),
                    )
                    .for("update");
                  if (stored === undefined) return false;
                  yield* tx
                    .update(managedDatabase)
                    .set({ ...applyBackupFacts(stored, facts, now), updatedAt: now })
                    .where(eq(managedDatabase.id, facts.databaseId));
                  return true;
                }),
              )
              .pipe(Effect.orDie)
          : Effect.succeed(false),
    });
  }),
);

// The service of a server built without a database (tests of the routes): it stores nothing and refuses every report, as a panel
// that has no placement for any database would.
export const unconfiguredBackupFactsRows = BackupFactsRows.of({
  record: () => Effect.succeed(false),
});
