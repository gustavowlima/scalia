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
  // The database the restore reads from: its image, repo and secrets are the copy's (T068).
  readonly source: string;
  readonly send: AgentTransport;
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

// Maps the restore phases to agent operations. switchTo makes the copy the database on its VM (pitr.switch): the unit is
// pointed at the restored volume and restarted, so the database keeps its address and the services their connection.
export const agentRestoreDriver = (options: AgentRestoreOptions): RestoreDriver => {
  const { send } = options;
  const checkSchedule = options.checkSchedule ?? DEFAULT_CHECK_SCHEDULE;
  return {
    restore: (instanceId, pointInTime) =>
      toPromise(
        step(send, "pitr.restore", {
          op: "pitr.restore",
          instance: instanceId,
          source: options.source,
          pointInTime: toPointInTime(pointInTime),
        }).pipe(
          Effect.andThen(
            step(send, "pitr.start", {
              op: "pitr.start",
              instance: instanceId,
              source: options.source,
            }),
          ),
        ),
      ),
    validate: (instanceId) =>
      toPromise(
        step(send, "pitr.check", { op: "pitr.check", instance: instanceId }).pipe(
          Effect.retry(checkSchedule),
          Effect.as(true),
          Effect.catch(() => Effect.succeed(false)),
        ),
      ),
    switchTo: (instanceId) =>
      toPromise(
        step(send, "pitr.switch", {
          op: "pitr.switch",
          instance: instanceId,
          source: options.source,
        }),
      ),
    discard: (instanceId) =>
      toPromise(step(send, "pitr.discard", { op: "pitr.discard", instance: instanceId })),
  };
};

// The driver the panel serves: each call finds the restore's database and the VM it runs on, then drives that VM. The restore id
// is the copy's instance id (rpc/handlers.ts database.restore). A restore of a database with no VM fails the step with the cause.
export const routedRestoreDriver = (
  resolve: (instanceId: string) => Promise<RestoreDriver>,
): RestoreDriver => ({
  restore: async (instanceId, pointInTime) =>
    (await resolve(instanceId)).restore(instanceId, pointInTime),
  validate: async (instanceId) => (await resolve(instanceId)).validate(instanceId),
  switchTo: async (instanceId) => (await resolve(instanceId)).switchTo(instanceId),
  discard: async (instanceId) => (await resolve(instanceId)).discard(instanceId),
});
