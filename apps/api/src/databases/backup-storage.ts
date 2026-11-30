// The backup storage as a database sees it (S13). The panel records one fact about a storage connection's health: the
// result of its last test (storage.connect, storage.validate). A failed test leaves the connection "failed" until a test
// passes, and backups to it are reported as failing on the database page and drawer and in the backup alerts.
import type { StorageRecord, Store } from "@/rpc/store";

// A failed test: the time it ran and the failed status. The declared settings stay as they were, to be fixed and retested.
export const failedTest = (record: StorageRecord, lastTested: string): StorageRecord => ({
  ...record,
  connection: { ...record.connection, status: "failed" },
  lastTested,
});

export const storageReachable = (record: StorageRecord): boolean =>
  record.connection.status !== "failed";

// DatabaseSummary.backupStorage: undefined when the database has no storage (a preview) or it no longer exists.
export const backupStorageOf = async (store: Store, storageId: string | null) => {
  if (storageId === null) return undefined;
  const record = await store.storage.get(storageId);
  if (record === undefined) return undefined;
  return {
    name: record.name,
    reachable: storageReachable(record),
    lastTested: record.lastTested ?? null,
  };
};
