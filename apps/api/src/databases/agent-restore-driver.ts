import type { RestoreDriver } from "@/databases/restore";

// The operations the agent accepts for a point-in-time restore (apps/agent/src/exec/agent-exec.ts). The API sends them over
// the agent link. The types are repeated here because the agent's schema lives in an app, and apps do not import apps; a
// shared package for the operation contract is the follow-up (see the restore spec).
export type RestoreOperation =
  | {
      readonly op: "pitr.restore";
      readonly instance: string;
      readonly stanza: string;
      readonly pointInTime: string;
    }
  | { readonly op: "pitr.start"; readonly instance: string; readonly port: number }
  | { readonly op: "pitr.check"; readonly instance: string; readonly port: number }
  | { readonly op: "pitr.discard"; readonly instance: string };

export type AgentReply = { readonly ok: true } | { readonly ok: false; readonly cause: string };

// The link to the agent of the VM that runs the restore. It is a port: the agent link itself is task T028.
export type AgentTransport = (operation: RestoreOperation) => Promise<AgentReply>;

export type AgentRestoreOptions = {
  readonly stanza: string;
  readonly send: AgentTransport;
  // The port the restored server listens on. The caller picks a free one per instance on the VM.
  readonly portFor: (instanceId: string) => number;
  // The check is retried: a restored server rejects connections until it has replayed its WAL and been promoted.
  readonly checkAttempts?: number;
  readonly pause?: (milliseconds: number) => Promise<void>;
};

// The restore's wire time is ISO 8601 in UTC, to the second: pgBackRest reads a target without a zone as local time.
const toPointInTime = (value: Date): string => value.toISOString().replace(/\.\d{3}Z$/, "Z");

const expectOk = (reply: AgentReply, step: string): void => {
  if (!reply.ok) throw new Error(`${step} refused by the agent: ${reply.cause}`);
};

// Maps the restore phases to agent operations. switchTo sends nothing: the restored copy is already promoted and
// running, and pointing the environment at it is the panel's routing change, not a VM operation.
export const agentRestoreDriver = (options: AgentRestoreOptions): RestoreDriver => ({
  restore: async (instanceId, pointInTime) => {
    const port = options.portFor(instanceId);
    expectOk(
      await options.send({
        op: "pitr.restore",
        instance: instanceId,
        stanza: options.stanza,
        pointInTime: toPointInTime(pointInTime),
      }),
      "pitr.restore",
    );
    expectOk(await options.send({ op: "pitr.start", instance: instanceId, port }), "pitr.start");
  },
  validate: async (instanceId) => {
    const attempts = options.checkAttempts ?? 60;
    const pause = options.pause ?? ((milliseconds: number) => Bun.sleep(milliseconds));
    for (let attempt = 1; attempt <= attempts; attempt++) {
      const reply = await options.send({
        op: "pitr.check",
        instance: instanceId,
        port: options.portFor(instanceId),
      });
      if (reply.ok) return true;
      if (attempt < attempts) await pause(1000);
    }
    return false;
  },
  switchTo: async () => {},
  discard: async (instanceId) => {
    expectOk(await options.send({ op: "pitr.discard", instance: instanceId }), "pitr.discard");
  },
});
