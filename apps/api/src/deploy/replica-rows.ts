// The database side of the replica create path (deploy/replica-start.ts): the replica rows it writes, and the facts of the
// VMs and environments it reads. The store (rpc/store.ts) carries neither a replica's release, nor a VM's capacity or
// replica block, nor an environment's subnet allocation, so the path reads them here. A database failure is a defect
// (orDie), like replica-address.ts.
import { Capabilities } from "@scalia/contracts";
import { and, eq, inArray, isNotNull } from "drizzle-orm";
import { Context, Effect, Layer, Option, Schema } from "effect";
import { makePanelDrizzle } from "@/db/client";
import { environment, managedDatabase, release, replica, service, vm } from "@/db/schema";

// A replica row. status is "placed" once the VM is chosen and "running" once replica.start answered ok.
export type ReplicaRow = {
  readonly id: string;
  readonly releaseId: string;
  readonly vmId: string;
  readonly ip: string | null;
  readonly status: string | null;
};

// A replica that holds capacity on its VM: placed or running, with the sizes of its service.
export type LoadedReplica = ReplicaRow & {
  readonly serviceId: string;
  // The release it runs: what a drain moves it with (bug drain-stopped-replicas).
  readonly imageDigest: string;
  readonly releaseNumber: number;
  // The service's class; memoryMb and cpuMillicores are recorded only for the custom class (slotsOf sizes the others).
  readonly resourceClass: string | null;
  readonly memoryMb: number | null;
  readonly cpuMillicores: number | null;
};

export type WorkerVm = {
  readonly id: string;
  readonly roles: ReadonlyArray<string>;
  readonly state: string;
  // Null when the VM registration has not recorded its host facts (vm.capabilities).
  readonly capabilities: Schema.Schema.Type<typeof Capabilities> | null;
  // The VM's /22 block index in the replica plan (network/ipam.ts vmBlock), as decimal text; null until recorded.
  readonly replicaBlock: string | null;
};

export class ReplicaRows extends Context.Service<
  ReplicaRows,
  {
    readonly find: (replicaId: string) => Effect.Effect<ReplicaRow | undefined>;
    // Records a placed replica. An existing row with the id is kept as it is: a placement is never repeated.
    readonly place: (row: {
      readonly id: string;
      readonly releaseId: string;
      readonly vmId: string;
    }) => Effect.Effect<void>;
    readonly setStatus: (replicaId: string, status: string) => Effect.Effect<void>;
    // Moves a replica's row to another VM for a drain (T074): its address is cleared and it is placed again there.
    readonly relocate: (replicaId: string, vmId: string) => Effect.Effect<void>;
    readonly loaded: Effect.Effect<ReadonlyArray<LoadedReplica>>;
    readonly workersOf: (orgId: string) => Effect.Effect<ReadonlyArray<WorkerVm>>;
    // The environment's subnet allocation, which is the pair index of its /27 (network/ipam.ts pairSubnet); null when unset.
    readonly subnetAllocOf: (environmentId: string) => Effect.Effect<number | null>;
    // The addresses managed databases hold on a VM (databases/provision.ts): a replica never takes one of them.
    readonly reservedIps: (vmId: string) => Effect.Effect<ReadonlyArray<string>>;
  }
>()("api/deploy/ReplicaRows") {}

const decodeCapabilities = Schema.decodeUnknownOption(Capabilities);
const decodeRoles = Schema.decodeUnknownOption(Schema.Array(Schema.String));

export const replicaRowsPostgres = Layer.effect(
  ReplicaRows,
  Effect.gen(function* () {
    const db = yield* makePanelDrizzle;
    return ReplicaRows.of({
      find: (replicaId) =>
        db
          .select({
            id: replica.id,
            releaseId: replica.releaseId,
            vmId: replica.vmId,
            ip: replica.ip,
            status: replica.status,
          })
          .from(replica)
          .where(eq(replica.id, replicaId))
          .pipe(
            Effect.orDie,
            Effect.map((rows) =>
              rows.flatMap(
                (row): Array<ReplicaRow> =>
                  row.releaseId === null ? [] : [{ ...row, releaseId: row.releaseId }],
              ),
            ),
            Effect.map((rows) => rows[0]),
          ),
      place: (row) =>
        db
          .insert(replica)
          .values({ id: row.id, releaseId: row.releaseId, vmId: row.vmId, status: "placed" })
          .onConflictDoNothing({ target: replica.id })
          .pipe(Effect.orDie, Effect.asVoid),
      relocate: (replicaId, vmId) =>
        db
          .update(replica)
          .set({ vmId, ip: null, status: "placed", updatedAt: new Date() })
          .where(eq(replica.id, replicaId))
          .pipe(Effect.orDie, Effect.asVoid),
      setStatus: (replicaId, status) =>
        db
          .update(replica)
          .set({ status, updatedAt: new Date() })
          .where(eq(replica.id, replicaId))
          .pipe(Effect.orDie, Effect.asVoid),
      loaded: db
        .select({
          id: replica.id,
          releaseId: replica.releaseId,
          vmId: replica.vmId,
          ip: replica.ip,
          status: replica.status,
          serviceId: release.serviceId,
          imageDigest: release.imageDigest,
          releaseNumber: release.number,
          resourceClass: service.resourceClass,
          memoryMb: service.memoryMb,
          cpuMillicores: service.cpuMillicores,
        })
        .from(replica)
        .innerJoin(release, eq(replica.releaseId, release.id))
        .innerJoin(service, eq(release.serviceId, service.id))
        .where(and(inArray(replica.status, ["placed", "running"]), isNotNull(replica.releaseId)))
        .pipe(
          Effect.orDie,
          Effect.map((rows) =>
            rows.flatMap(
              (row): Array<LoadedReplica> =>
                row.releaseId === null ? [] : [{ ...row, releaseId: row.releaseId }],
            ),
          ),
        ),
      workersOf: (orgId) =>
        db
          .select({
            id: vm.id,
            roles: vm.roles,
            state: vm.state,
            capabilities: vm.capabilities,
            replicaBlock: vm.replicaBlock,
          })
          .from(vm)
          .where(eq(vm.orgId, orgId))
          .pipe(
            Effect.orDie,
            Effect.map((rows) =>
              rows.map(
                (row): WorkerVm => ({
                  id: row.id,
                  roles: Option.getOrElse(decodeRoles(row.roles), (): ReadonlyArray<string> => []),
                  state: row.state,
                  capabilities: Option.getOrNull(decodeCapabilities(row.capabilities)),
                  replicaBlock: row.replicaBlock,
                }),
              ),
            ),
          ),
      subnetAllocOf: (environmentId) =>
        db
          .select({ subnetAlloc: environment.subnetAlloc })
          .from(environment)
          .where(eq(environment.id, environmentId))
          .pipe(
            Effect.orDie,
            Effect.map((rows) => rows[0]?.subnetAlloc ?? null),
          ),
      reservedIps: (vmId) =>
        db
          .select({ ip: managedDatabase.ip })
          .from(managedDatabase)
          .where(and(eq(managedDatabase.vmId, vmId), isNotNull(managedDatabase.ip)))
          .pipe(
            Effect.orDie,
            Effect.map((rows) => rows.flatMap((row) => (row.ip === null ? [] : [row.ip]))),
          ),
    });
  }),
);
