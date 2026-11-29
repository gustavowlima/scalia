// Scheduled routines of the panel (T069, T084). A job is a named effect plus the schedule that repeats it.
// The schedule is a value the caller passes in, so tests pass Schedule.recurs(0) and production uses the default
// each routine defines next to itself.
import { Effect, type Schedule } from "effect";

export type Job<R = never> = {
  readonly name: string;
  readonly schedule: Schedule.Schedule<unknown, unknown>;
  readonly run: Effect.Effect<void, never, R>;
};

// A failed run is logged and the schedule still decides the next one: one bad run never stops a routine.
export const runJob = <R>(job: Job<R>): Effect.Effect<void, never, R> =>
  job.run.pipe(
    Effect.catchCause((cause) => Effect.logError(`job ${job.name} failed`, cause)),
    Effect.repeat(job.schedule),
    Effect.asVoid,
  );

// Every job runs on its own schedule, at the same time. The caller forks the result (Effect.forkDetach) and owns it.
export const runJobs = <R>(jobs: ReadonlyArray<Job<R>>): Effect.Effect<void, never, R> =>
  Effect.all(
    jobs.map((job) => runJob(job)),
    { concurrency: "unbounded", discard: true },
  );
