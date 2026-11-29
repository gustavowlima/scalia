// Running a deploy operation (T039, T044): the engine (deploy/operation.ts) over the panel store. deploy.start runs a new
// operation from pending; resumeOpenDeploys, at panel start, runs an operation the panel stopped in the middle from its stored
// record, so no finished step runs twice. A completed deploy promotes its release; one that did not complete marks it failed.
import { Effect } from "effect";
import type { ReplicaDriver } from "@/deploy/driver";
import { stepsFor } from "@/deploy/driver";
import type { OperationRecord, Steps } from "@/deploy/operation";
import { resume } from "@/deploy/operation";
import { plan } from "@/deploy/plan";
import type { ReleaseRecord, ServiceRecord, Store, StoredOperation } from "@/rpc/store";

export const runEngine = (
  store: Store,
  steps: Steps,
  operation: Pick<StoredOperation, "id" | "kind" | "targetId">,
  // What the caller records once the operation ends (the release's promotion or failure). It runs inside the same
  // uninterruptible step: deploy.start holds the RPC request, and a caller that leaves must not strand the release.
  settle: (ok: boolean) => Promise<unknown>,
  // The stored record to continue from; absent for a new operation, which starts in pending.
  from?: OperationRecord,
) =>
  Effect.uninterruptible(
    Effect.promise(async () => {
      let last: OperationRecord = from ?? {
        id: operation.id,
        phase: "pending",
        completedSteps: [],
      };
      const persist = async (record: OperationRecord) => {
        last = record;
        await store.operations.put({ ...record, ...operation });
      };
      await persist(last);
      const result = await resume(last, { steps, ledger: new Map(), persist });
      if (!result.ok) {
        await store.operations.put({
          ...last,
          ...operation,
          error: { cause: result.error.cause, fix: result.error.fix },
        });
      }
      await settle(result.ok);
      return result;
    }),
  );

// Replica actions for one release. ponytail: current replicas are not tracked per release (ReplicaRef has no service or release), so every desired replica is a create.
export const replicaActions = (
  service: ServiceRecord,
  releaseNumber: number,
  releaseId: string,
) => {
  const desired = Array.from({ length: service.replicas ?? 1 }, (_, index) => ({
    releaseNumber,
    replicaId: `${releaseId}-${index}`,
  }));
  return plan([], desired);
};

// Makes one release live and supersedes the release that was live before it. The machine allows superseded -> live for rollback.
export const promote = async (store: Store, serviceId: string, release: ReleaseRecord) => {
  for (const other of await store.releases.list(serviceId)) {
    if (other.status === "live" && other.id !== release.id)
      await store.releases.put({ ...other, status: "superseded" });
  }
  await store.releases.put({ ...release, status: "live" });
};

// At panel start: every deploy the panel stopped in the middle runs on from its stored phase. An operation whose release is
// no longer deploying cannot run on; it is closed as rolled back with the cause, so it does not stay open forever.
export const resumeOpenDeploys = (store: Store, driver: ReplicaDriver) =>
  Effect.gen(function* () {
    const open = yield* Effect.promise(() => store.operations.open());
    for (const operation of open.filter((item) => item.kind === "deploy")) {
      const service = yield* Effect.promise(() => store.services.get(operation.targetId));
      const release =
        service === undefined
          ? undefined
          : (yield* Effect.promise(() => store.releases.list(service.id)))
              .filter((item) => item.status === "deploying")
              .sort((a, b) => b.number - a.number)[0];
      if (service === undefined || release === undefined) {
        yield* Effect.promise(() =>
          store.operations.put({
            ...operation,
            phase: "rolled_back",
            error: {
              cause:
                "the panel restarted during this deploy, and its release is no longer deploying",
              fix: "Start a new deploy of the service",
            },
          }),
        );
        continue;
      }
      const steps = stepsFor(
        driver,
        service.id,
        release.imageDigest,
        replicaActions(service, release.number, release.id),
      );
      const identity = { id: operation.id, kind: operation.kind, targetId: operation.targetId };
      const settle = (ok: boolean) =>
        ok
          ? promote(store, service.id, release)
          : store.releases.put({ ...release, status: "failed" });
      const result = yield* runEngine(store, steps, identity, settle, operation);
      yield* Effect.logInfo("deploy resumed after a panel restart", {
        operationId: operation.id,
        phase: result.phase,
      });
    }
  });
