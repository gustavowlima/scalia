// The VM procedure the 002-web panel adds: the services a server runs (FR-033) and whether a drain could move them.
// handlers.ts spreads it in.
import type { PanelRpcs } from "@scalia/contracts";
import { Effect } from "effect";
import type { RpcGroup } from "effect/rpc";
import { readAccess, required } from "@/rpc/access";
import { type AuthenticatorShape, callerOf } from "@/rpc/ports";
import type { ReleaseRecord, Store, VmRecord } from "@/rpc/store";
import { planDrain, type ReplicaRef, type WorkerVm } from "@/vms/drain";
import { isolatesFromScheduling } from "@/vms/state";

type VmHandlers = Pick<RpcGroup.HandlersFrom<PanelRpcs>, "vm.services">;

// Replica ids are "<releaseId>-<index>" (rpc/handlers.ts replicaActions), so a replica names its release. The record of
// a replica holds only its id and VM, so the release comes from the id and the service from the release.
const releaseOfReplica = (replicaId: string, releases: ReadonlyArray<ReleaseRecord>) =>
  releases.find(
    (release) =>
      replicaId.startsWith(`${release.id}-`) &&
      /^\d+$/.test(replicaId.slice(release.id.length + 1)),
  );

// Workers a replica of this VM could move to: the VM itself (marked draining, as the drain marks it) and the other
// VMs of the organization that are not isolated from scheduling. Same set as vms/actions.ts drain.
// ponytail: no pool rule exists yet (S21 is phase 2), so pool-only placement cannot block a move here.
const workersFor = async (store: Store, vm: VmRecord): Promise<ReadonlyArray<WorkerVm>> =>
  (await store.vms.list())
    .filter((candidate) => candidate.orgId === vm.orgId)
    .filter((candidate) => candidate.id === vm.id || !isolatesFromScheduling(candidate.state))
    .map((candidate) => ({
      id: candidate.id,
      roles: candidate.id === vm.id ? [...candidate.roles, "draining"] : candidate.roles,
    }));

// The services with a replica on this VM, one row each: the replica count, every replica of the service, the status
// of the release they run ("live" when a live release has a replica here, otherwise the newest release's status), and
// the drain preview for this service's replicas here.
const servicesOnVm = async (store: Store, vm: VmRecord) => {
  const replicas = await store.replicas.list();
  if (!replicas.some((replica) => replica.vmId === vm.id)) return [];
  const workers = await workersFor(store, vm);
  const rows = [];
  for (const project of await store.projects.list(vm.orgId))
    for (const environment of await store.environments.list(project.id))
      for (const service of await store.services.list(environment.id)) {
        const releases = await store.releases.list(service.id);
        const everywhere = replicas.flatMap((replica) => {
          const release = releaseOfReplica(replica.id, releases);
          return release === undefined ? [] : [{ replica, release }];
        });
        const here = everywhere.filter((entry) => entry.replica.vmId === vm.id);
        if (here.length === 0) continue;
        const newest = here.reduce((a, b) => (b.release.number > a.release.number ? b : a));
        const live = here.find((entry) => entry.release.status === "live");
        const onVm: ReplicaRef[] = here.map((entry) => entry.replica);
        const drain = planDrain(onVm, workers, 0);
        rows.push({
          serviceId: service.id,
          name: service.name ?? service.id,
          project: project.name,
          environment: environment.name,
          replicas: here.length,
          totalReplicas: everywhere.length,
          status: (live ?? newest).release.status,
          movable: drain.ok,
          ...(drain.ok ? {} : { moveBlock: { cause: drain.cause, fix: drain.fix } }),
        });
      }
  return rows;
};

export const webVmProcedures = (store: Store, authenticator: AuthenticatorShape) =>
  ({
    "vm.services": (payload, { headers }) =>
      Effect.gen(function* () {
        const principal = yield* callerOf(authenticator, headers);
        const vm = yield* required(
          "vm",
          payload.vmId,
          () => store.vms.get(payload.vmId),
          "Check the VM id with vm.list",
        );
        yield* readAccess(store, principal, "vm.services", { orgId: vm.orgId });
        return yield* Effect.promise(() => servicesOnVm(store, vm));
      }),
  }) satisfies VmHandlers;
