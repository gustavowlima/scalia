import type { RestoreOperation } from "@scalia/contracts";
import { Data, Effect, Schedule } from "effect";
import type { RestoreDriver } from "@/databases/restore";

// The link to the agent of the VM that runs the restore. It is an Effect port: the agent link itself is task T028.
export type AgentReply = { readonly ok: true } | { readonly ok: false; readonly cause: string };
export type AgentTransport = (operation: RestoreOperation) => Effect.Effect<AgentReply>;

// A step the agent refused. The restore job records it as the step's failure.
export class AgentRefused extends Data.TaggedError("AgentRefused")<{
  readonly step: string;
  readonly cause: string;
}> {}

// The check is retried while the restored server rejects connections (it has not finished replaying its WAL and
// promoting). A minute at one second a try, unless the caller says otherwise.
export const DEFAULT_CHECK_SCHEDULE = Schedule.spaced("1 second").pipe(
  Schedule.upTo({ times: 59 }),
);

export type AgentRestoreOptions = {
  readonly stanza: string;
  readonly send: AgentTransport;
  // The port the restored server listens on. The caller picks a free one per instance on the VM.
  readonly portFor: (instanceId: string) => number;
  readonly checkSchedule?: Schedule.Schedule<unknown, AgentRefused>;
};

// The restore's wire time is ISO 8601 in UTC, to the second: pgBackRest reads a target without a zone as local time.
const toPointInTime = (value: Date): string => value.toISOString().replace(/\.\d{3}Z$/, "Z");

// Sends one operation and turns a refusal into the typed failure of the named step.
const step = (
  send: AgentTransport,
  name: string,
  operation: RestoreOperation,
): Effect.Effect<void, AgentRefused> =>
  send(operation).pipe(
    Effect.flatMap((reply) =>
      reply.ok ? Effect.void : Effect.fail(new AgentRefused({ step: name, cause: reply.cause })),
    ),
  );

// The RestoreDriver is a Promise port: the restore job awaits it. Each method runs its Effect at that boundary, and a
// refusal reaches the job as an Error that names the step and carries the agent's cause.
const toPromise = <A>(program: Effect.Effect<A, AgentRefused>): Promise<A> =>
  Effect.runPromise(
    program.pipe(
      Effect.mapError((error) => new Error(`${error.step} refused by the agent: ${error.cause}`)),
    ),
  );

// Maps the restore phases to agent operations. switchTo sends nothing: the restored copy is already promoted and
// running, and pointing the environment at it is the panel's routing change, not a VM operation.
export const agentRestoreDriver = (options: AgentRestoreOptions): RestoreDriver => {
  const { send } = options;
  const checkSchedule = options.checkSchedule ?? DEFAULT_CHECK_SCHEDULE;
  return {
    restore: (instanceId, pointInTime) =>
      toPromise(
        step(send, "pitr.restore", {
          op: "pitr.restore",
          instance: instanceId,
          stanza: options.stanza,
          pointInTime: toPointInTime(pointInTime),
        }).pipe(
          Effect.andThen(
            step(send, "pitr.start", {
              op: "pitr.start",
              instance: instanceId,
              port: options.portFor(instanceId),
            }),
          ),
        ),
      ),
    validate: (instanceId) =>
      toPromise(
        step(send, "pitr.check", {
          op: "pitr.check",
          instance: instanceId,
          port: options.portFor(instanceId),
        }).pipe(
          Effect.retry(checkSchedule),
          Effect.as(true),
          Effect.catch(() => Effect.succeed(false)),
        ),
      ),
    switchTo: async () => {},
    discard: (instanceId) =>
      toPromise(step(send, "pitr.discard", { op: "pitr.discard", instance: instanceId })),
  };
};
