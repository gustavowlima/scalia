// spec 005-database-backup-reliability against scalia_test: the rows that keep the backup facts of a managed database. Runs only when
// a test database is configured, and refuses any database whose name does not end in _test.
import { expect, test } from "bun:test";
import type { DatabaseBackupFacts } from "@scalia/contracts";
import { Effect, Layer, ManagedRuntime } from "effect";
import { BackupFactsRows, backupFactsRowsPostgres } from "@/databases/backup-facts-rows";
import { PanelDbLive } from "@/db/client";

const url = process.env.SCALIA_DB_URL ?? "";
const hasDb = url !== "";
if (hasDb && !new URL(url).pathname.slice(1).endsWith("_test")) {
  throw new Error(
    "SCALIA_DB_URL must point at a database whose name ends in _test; refusing to run",
  );
}

// One organization with two worker VMs and a database placed on the first.
const seed = async (sql: Bun.SQL) => {
  const suffix = crypto.randomUUID().slice(0, 8);
  const [org] = await sql`insert into organization (id, name, slug)
    values (gen_random_uuid(), 'facts org', ${`facts-org-${suffix}`}) returning id`;
  const [project] = await sql`insert into project (id, org_id, name, slug)
    values (gen_random_uuid(), ${org.id}, 'facts project', ${`facts-prj-${suffix}`}) returning id`;
  const [env] = await sql`insert into environment (id, project_id, name, kind, subnet_alloc)
    values (gen_random_uuid(), ${project.id}, 'prod', 'standard', 0) returning id`;
  const vm = async (name: string, block: string) =>
    (
      await sql`insert into vm (id, org_id, name, roles, state, replica_block)
        values (gen_random_uuid(), ${org.id}, ${`${name}-${suffix}`}, '["worker"]'::jsonb, 'ready', ${block}) returning id`
    )[0].id as string;
  const mine = await vm("worker-a", "4");
  const other = await vm("worker-b", "8");
  const databaseId = crypto.randomUUID();
  await sql`insert into managed_database (id, env_id, version, size_class, status, vm_id, ip)
    values (${databaseId}, ${env.id}, '18', 'small', 'ready', ${mine}, '10.96.16.2')`;
  return { databaseId, mine, other };
};

const facts = (
  databaseId: string,
  patch: Partial<DatabaseBackupFacts> = {},
): DatabaseBackupFacts => ({
  databaseId,
  lastBackup: { type: "full", finishedAt: "2026-11-30T09:00:00Z" },
  lastFullBackupAt: "2026-11-30T09:00:00Z",
  archive: { lagSeconds: 4, failedSinceLastSuccess: 2, lastArchivedAt: "2026-11-30T11:59:50Z" },
  walDroppedAt: null,
  ...patch,
});

const rowOf = async (sql: Bun.SQL, databaseId: string) =>
  (
    await sql`select last_backup_at, last_backup_type, wal_lag_seconds, archive_failed_count, last_archived_at,
      facts_reported_at, wal_gap_from, wal_gap_to from managed_database where id = ${databaseId}`
  )[0] as Record<string, Date | string | number | null>;

// `record` as a Promise, the way these tests await it.
type RecordFacts = (vmId: string, facts: DatabaseBackupFacts, now: Date) => Promise<boolean>;

const withRows = async <A>(use: (record: RecordFacts) => Promise<A>) => {
  const runtime = ManagedRuntime.make(
    Layer.mergeAll(backupFactsRowsPostgres.pipe(Layer.provide(PanelDbLive))),
  );
  try {
    const rows = await runtime.runPromise(Effect.service(BackupFactsRows));
    return await use((vmId, report, now) => runtime.runPromise(rows.record(vmId, report, now)));
  } finally {
    await runtime.dispose();
  }
};

const NOW = new Date("2026-11-30T12:00:00Z");

test.skipIf(!hasDb)(
  "a report from the VM of the database is stored, with the panel's clock @005-database-backup-reliability @FR-007",
  async () => {
    const sql = new Bun.SQL(url);
    try {
      const { databaseId, mine } = await seed(sql);
      const stored = await withRows((record) => record(mine, facts(databaseId), NOW));
      expect(stored).toBe(true);
      const row = await rowOf(sql, databaseId);
      expect(row.last_backup_at).toEqual(new Date("2026-11-30T09:00:00Z"));
      expect(row.last_backup_type).toBe("full");
      expect(row.wal_lag_seconds).toBe(4);
      expect(row.archive_failed_count).toBe(2);
      expect(row.last_archived_at).toEqual(new Date("2026-11-30T11:59:50Z"));
      expect(row.facts_reported_at).toEqual(NOW);
      expect(row.wal_gap_from).toBeNull();
    } finally {
      await sql.close();
    }
  },
);

test.skipIf(!hasDb)(
  "a report from another VM, or for an unknown database, writes nothing and says so @005-database-backup-reliability @FR-010",
  async () => {
    const sql = new Bun.SQL(url);
    try {
      const { databaseId, other } = await seed(sql);
      const foreign = await withRows((record) => record(other, facts(databaseId), NOW));
      expect(foreign).toBe(false);
      const row = await rowOf(sql, databaseId);
      expect(Object.values(row).every((value) => value === null)).toBe(true);
      const unknown = await withRows((record) => record(other, facts(crypto.randomUUID()), NOW));
      expect(unknown).toBe(false);
      // The contract allows any short id; the column is a uuid, so an id that is not one is refused, never a SQL error.
      const malformed = await withRows((record) => record(other, facts("not-a-uuid"), NOW));
      expect(malformed).toBe(false);
    } finally {
      await sql.close();
    }
  },
);

test.skipIf(!hasDb)(
  "a drop opens the interval with the earliest time and a full backup after it closes it @005-database-backup-reliability @FR-017 @FR-018",
  async () => {
    const sql = new Bun.SQL(url);
    try {
      const { databaseId, mine } = await seed(sql);
      await withRows(async (record) => {
        await record(mine, facts(databaseId, { walDroppedAt: "2026-11-30T10:05:00Z" }), NOW);
        let row = await rowOf(sql, databaseId);
        expect(row.wal_gap_from).toEqual(new Date("2026-11-30T10:05:00Z"));
        expect(row.wal_gap_to).toBeNull();
        await record(mine, facts(databaseId, { walDroppedAt: "2026-11-30T10:00:00Z" }), NOW);
        row = await rowOf(sql, databaseId);
        expect(row.wal_gap_from).toEqual(new Date("2026-11-30T10:00:00Z"));
        await record(
          mine,
          facts(databaseId, {
            lastBackup: { type: "incr", finishedAt: "2026-11-30T11:30:00Z" },
            lastFullBackupAt: "2026-11-30T11:00:00Z",
          }),
          NOW,
        );
        row = await rowOf(sql, databaseId);
        expect(row.wal_gap_from).toEqual(new Date("2026-11-30T10:00:00Z"));
        expect(row.wal_gap_to).toEqual(new Date("2026-11-30T11:00:00Z"));
        expect(row.last_backup_type).toBe("incr");
      });
    } finally {
      await sql.close();
    }
  },
);

test.skipIf(!hasDb)(
  "two reports of the same database at the same instant leave one consistent row @005-database-backup-reliability @FR-017",
  async () => {
    const sql = new Bun.SQL(url);
    try {
      const { databaseId, mine } = await seed(sql);
      await withRows(async (record) => {
        await Promise.all([
          record(mine, facts(databaseId, { walDroppedAt: "2026-11-30T10:10:00Z" }), NOW),
          record(mine, facts(databaseId, { walDroppedAt: "2026-11-30T10:00:00Z" }), NOW),
        ]);
      });
      const row = await rowOf(sql, databaseId);
      expect(row.wal_gap_from).toEqual(new Date("2026-11-30T10:00:00Z"));
      expect(row.wal_gap_to).toBeNull();
    } finally {
      await sql.close();
    }
  },
);
