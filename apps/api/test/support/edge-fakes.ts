// Fakes for the edge source (domains/edge-routes.ts): an EdgeStore over plain records, and an agent that answers the
// operations a VM receives, so a renewal runs its edge publish through the real AgentHub.
import type { SyncEvent } from "@scalia/contracts";
import { Effect, Stream } from "effect";
import type { AgentHub } from "@/agent/hub";
import type { EdgeStoreShape, EdgeVm, HostTarget } from "@/domains/edge-routes";

export type EdgeWorld = {
  readonly orgOf: Readonly<Record<string, string>>;
  readonly vms: Readonly<Record<string, ReadonlyArray<EdgeVm>>>;
  readonly targets: Readonly<Record<string, ReadonlyArray<HostTarget>>>;
  // The hosts with a stored certificate pair, by organization. Absent means none: an organization whose hosts have no pair yet.
  readonly certificates?: Readonly<Record<string, ReadonlyArray<string>>>;
};

export const fakeEdgeStore = (world: EdgeWorld): EdgeStoreShape => ({
  orgOf: (host) => Effect.succeed(world.orgOf[host] ?? null),
  vmsOf: (orgId) => Effect.succeed(world.vms[orgId] ?? []),
  hostTargetsOf: (orgId) => Effect.succeed(world.targets[orgId] ?? []),
  certificateHostsOf: (orgId) => Effect.succeed(world.certificates?.[orgId] ?? []),
  edgeOrgs: Effect.succeed(Object.keys(world.vms)),
  ensureAutoHost: () => Effect.succeed(null),
});

// `refuse` names operations (by their op) that this VM refuses with the given cause, whatever `ok` says: a refusal of one
// step, such as certificate.install, while the others pass.
export type EdgeVerdict = {
  readonly ok: boolean;
  readonly cause?: string;
  readonly refuse?: Readonly<Record<string, string>>;
};

// The agent fake: answers every operation a VM receives with that VM's verdict (a publish and its withdraw both need an
// answer). Each operation is recorded in `asked` before it is answered. The follower runs until its scope closes, so the
// caller forks it: Effect.forkScoped(answerEdges(...)).
export const answerEdges = (
  hub: AgentHub["Service"],
  verdicts: Readonly<Record<string, EdgeVerdict>>,
  asked: Array<SyncEvent["event"]>,
) =>
  Effect.forEach(
    Object.entries(verdicts),
    ([vmId, verdict]) => {
      const answered = new Set<string>();
      return hub.follow(vmId, 1).pipe(
        Stream.filter((event: SyncEvent) => event.event.kind === "operation"),
        Stream.runForEach((event) => {
          // The follower replays from sequence 1, so an operation is answered once.
          if (event.event.kind !== "operation" || answered.has(event.event.operationId))
            return Effect.void;
          answered.add(event.event.operationId);
          asked.push(event.event);
          const refusedCause = verdict.refuse?.[event.event.operation.op];
          return hub.complete(
            vmId,
            event.event.operationId,
            refusedCause !== undefined
              ? { ok: false, cause: refusedCause }
              : verdict.ok
                ? { ok: true }
                : { ok: false, cause: verdict.cause ?? "refused" },
          );
        }),
        Effect.orDie,
      );
    },
    { concurrency: "unbounded", discard: true },
  );
