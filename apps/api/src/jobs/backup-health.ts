// The BackupHealth adapter (T069): reads the databases and their backup facts from the store and sends each alert to
// the log. The store port has no list of all organizations, so the walk starts from the organizations that own a VM:
// a managed database runs on a VM, so an organization without a VM has no database to watch.
// The storage probe is a port the caller may supply. The process has no data key to sign storage requests, so it
// supplies none, and the storage check then reads the result of the storage's last test (storage.validate). See index.ts.
import { Clock, Effect, Layer } from "effect";
import { storageReachable } from "@/databases/backup-storage";
import type { BackupHealthShape, MonitoredDatabase } from "@/databases/monitor";
import { BackupHealth } from "@/databases/monitor";
import { type DatabaseRecord, PanelStore, type StorageRecord, type Store } from "@/rpc/store";

export type StorageProbe = (storage: StorageRecord) => Effect.Effect<boolean>;

// Every database of every organization that owns a VM, through the store's project, environment and database lists. A preview
// database with no backup storage never has a backup, so it is not watched (bug preview-backup-alert); outside preview a
// database cannot be created without storage.
const allDatabases = (store: Store): Effect.Effect<ReadonlyArray<DatabaseRecord>> =>
  Effect.promise(async () => {
    const orgs = [...new Set((await store.vms.list()).map((vm) => vm.orgId))];
    const projects = (await Promise.all(orgs.map((orgId) => store.projects.list(orgId)))).flat();
    const environments = (
      await Promise.all(projects.map((project) => store.environments.list(project.id)))
    ).flat();
    const lists = await Promise.all(
      environments.map(async (environment) =>
        (await store.databases.list(environment.id)).filter(
          (database) => environment.kind !== "preview" || database.storageId !== null,
        ),
      ),
    );
    return lists.flat();
  });

const instant = (iso: string | null | undefined): Date | null =>
  iso === null || iso === undefined ? null : new Date(iso);

// A database's facts: the store's fields, and storage reachability from the probe when one is given.
const toMonitored = (
  store: Store,
  probe: StorageProbe | undefined,
  database: DatabaseRecord,
): Effect.Effect<MonitoredDatabase> =>
  Effect.gen(function* () {
    const storageId = database.storageId;
    const storage =
      storageId === null ? undefined : yield* Effect.promise(() => store.storage.get(storageId));
    // Without a probe, the storage's last recorded test answers (databases/backup-storage.ts).
    const reachable =
      storage === undefined
        ? true
        : probe === undefined
          ? storageReachable(storage)
          : yield* probe(storage);
    return {
      id: database.id,
      state: {
        lastBackupAt: database.lastBackupAt ? new Date(database.lastBackupAt) : null,
        walLagSeconds: database.walLagS ?? 0,
        storageReachable: reachable,
        factsReportedAt: instant(database.factsReportedAt),
        // The Postgres store always carries it; a record with none (the in-memory store) is old, so it gets no grace.
        createdAt: instant(database.createdAt) ?? new Date(0),
        walGapFrom: instant(database.walGapFrom),
        walGapTo: instant(database.walGapTo),
      },
    };
  });

export const storeBackupHealth = (options: { readonly storageProbe?: StorageProbe } = {}) =>
  Layer.effect(
    BackupHealth,
    Effect.gen(function* () {
      const store = yield* PanelStore;
      const shape: BackupHealthShape = {
        databases: allDatabases(store).pipe(
          Effect.flatMap((databases) =>
            Effect.all(
              databases.map((database) => toMonitored(store, options.storageProbe, database)),
              { concurrency: "unbounded" },
            ),
          ),
        ),
        now: Clock.currentTimeMillis.pipe(Effect.map((millis) => new Date(millis))),
        alert: (databaseId, alert) =>
          Effect.logWarning(
            `backup alert on database ${databaseId}: ${alert.kind}: ${alert.cause}. Fix: ${alert.fix}`,
          ),
      };
      return shape;
    }),
  );
