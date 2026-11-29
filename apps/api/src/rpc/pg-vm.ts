// The VM row of the Postgres store and its record (split out of pg-store.ts, which is over the file-size limit). A put writes only
// the facts the record carries: a field it leaves out keeps the stored value.
import { eq, isNotNull, sql } from "drizzle-orm";
import { Effect } from "effect";
import type { makePanelDrizzle } from "@/db/client";
import * as schema from "@/db/schema";
import type { AllocationPick, Store, VmRecord } from "@/rpc/store";

type VmRow = typeof schema.vm.$inferSelect;
type Db = Effect.Success<typeof makePanelDrizzle>;
type Run = <A>(use: (db: Db) => Effect.Effect<A, unknown>) => Promise<A>;

export const toVm = (row: VmRow): VmRecord => {
  // Invariant: the boot report writes capabilities with the five host facts (agent/boot-report.ts), decoded by its contract.
  const caps = row.capabilities as { cpus?: number; memoryMb?: number; diskMb?: number } | null;
  return {
    id: row.id,
    orgId: row.orgId,
    // Invariant: roles is written from the registration's string array.
    roles: row.roles as ReadonlyArray<string>,
    name: row.name,
    state: row.state,
    // Set only when the agent has reported a heartbeat (spec 002-web FR-033).
    ...(row.lastSeenAt === null ? {} : { lastSeenAt: row.lastSeenAt.toISOString() }),
    ...(row.replicaBlock === null ? {} : { replicaBlock: row.replicaBlock }),
    ...(row.wgIp === null ? {} : { wgIp: row.wgIp, address: row.wgIp }),
    ...(row.wgPublicKey === null ? {} : { wgPublicKey: row.wgPublicKey }),
    ...(row.wgEndpoint === null ? {} : { wgEndpoint: row.wgEndpoint }),
    // T047: the server detail's capacity, versions and boot time, from the last boot report.
    ...(caps?.cpus === undefined || caps.memoryMb === undefined || caps.diskMb === undefined
      ? {}
      : { capacity: { cpus: caps.cpus, memoryMb: caps.memoryMb, diskMb: caps.diskMb } }),
    // Invariant: versions is written from the boot report's versions object, decoded by its contract.
    ...(row.versions === null
      ? {}
      : {
          versions: row.versions as {
            agent: string | null;
            edge: string | null;
            docker: string | null;
          },
        }),
    ...(row.bootedAt === null ? {} : { bootedAt: row.bootedAt.toISOString() }),
    // Invariant: os is written from the report's os object, decoded by its contract (HostOs).
    ...(row.os === null ? {} : { os: row.os as { id: string; version: string; kernel: string } }),
  };
};

export const vmFields = (vm: VmRecord) => ({
  orgId: vm.orgId,
  name: vm.name,
  roles: vm.roles,
  state: vm.state,
  updatedAt: new Date(),
  // A put without lastSeenAt keeps the stored value; with it, the agent's contact time is recorded.
  ...(vm.lastSeenAt === undefined
    ? {}
    : { lastSeenAt: vm.lastSeenAt === null ? null : new Date(vm.lastSeenAt) }),
  // A put without capabilities keeps the stored facts; the boot report writes them (agent/boot-report.ts).
  ...(vm.capabilities === undefined ? {} : { capabilities: vm.capabilities }),
  // A put without a replica block keeps the stored one (registration assigns it once).
  ...(vm.replicaBlock === undefined ? {} : { replicaBlock: vm.replicaBlock }),
  // A put without a WireGuard address keeps the stored one (registration assigns it once).
  ...(vm.wgIp === undefined ? {} : { wgIp: vm.wgIp }),
  // The mesh facts are written at registration; a put without them keeps the stored ones.
  ...(vm.wgPublicKey === undefined ? {} : { wgPublicKey: vm.wgPublicKey }),
  ...(vm.wgEndpoint === undefined ? {} : { wgEndpoint: vm.wgEndpoint }),
  // The boot report's versions and boot time (T047); a put without them keeps the stored ones.
  ...(vm.versions === undefined ? {} : { versions: vm.versions }),
  ...(vm.os === undefined ? {} : { os: vm.os }),
  ...(vm.bootedAt === undefined
    ? {}
    : { bootedAt: vm.bootedAt === null ? null : new Date(vm.bootedAt) }),
});

export const vmsOf = (run: Run): Store["vms"] => ({
  put: async (vm) => {
    const fields = vmFields(vm);
    await run((db) =>
      db
        .insert(schema.vm)
        .values({ id: vm.id, ...fields })
        .onConflictDoUpdate({ target: schema.vm.id, set: fields }),
    );
  },
  get: async (vmId) => {
    const [row] = await run((db) =>
      db.select().from(schema.vm).where(eq(schema.vm.id, vmId)).limit(1),
    );
    return row === undefined ? undefined : toVm(row);
  },
  list: async () => (await run((db) => db.select().from(schema.vm))).map(toVm),
  // One transaction under an advisory lock (bug vm-address-race): two panels on this database allocate one at a time, so no two
  // VMs get the same block or address. The lock is released with the transaction.
  allocate: (vm, pick) =>
    run((db) =>
      db.transaction((tx) =>
        Effect.gen(function* () {
          yield* tx.execute(sql`select pg_advisory_xact_lock(hashtext('scalia.vm-allocate'))`);
          const held = yield* tx
            .select({ replicaBlock: schema.vm.replicaBlock, wgIp: schema.vm.wgIp })
            .from(schema.vm);
          const chosen: AllocationPick = pick({
            blocks: held.flatMap((row) =>
              row.replicaBlock === null ? [] : [Number(row.replicaBlock)],
            ),
            addresses: held.flatMap((row) => (row.wgIp === null ? [] : [row.wgIp])),
          });
          if (!chosen.ok) return chosen;
          const fields = vmFields({ ...vm, replicaBlock: chosen.replicaBlock, wgIp: chosen.wgIp });
          yield* tx
            .insert(schema.vm)
            .values({ id: vm.id, ...fields })
            .onConflictDoUpdate({ target: schema.vm.id, set: fields });
          return chosen;
        }),
      ),
    ),
  // One UPDATE of last_seen_at: the contact never writes the state (bug contact-overwrites-ready).
  touch: async (vmId, at) => {
    await run((db) =>
      db
        .update(schema.vm)
        .set({ lastSeenAt: new Date(at) })
        .where(eq(schema.vm.id, vmId)),
    );
  },
  replicaBlocks: async () =>
    (
      await run((db) =>
        db
          .select({ replicaBlock: schema.vm.replicaBlock })
          .from(schema.vm)
          .where(isNotNull(schema.vm.replicaBlock)),
      )
    ).flatMap((row) => (row.replicaBlock === null ? [] : [Number(row.replicaBlock)])),
});
