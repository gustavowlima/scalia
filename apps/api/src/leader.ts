// One active panel at a time (spec panel-leader). The agent hub is in memory and the panel's background work (renewals, deploy
// resumes, restore workflows) must not run twice, so a panel serves only while it holds a Postgres advisory lock, taken on a
// session of its own. A second panel on the same database waits for it. The lock goes with its session: a panel that dies, or
// whose session ends (a Postgres failover), lets the waiting one take over. The active panel checks its session on `check` and
// fails with LeadershipLost when it is gone, so the process exits and systemd starts it again, to wait like the other.
// Promise boundary: Bun.SQL is the client the auth database already uses (auth/index.ts); its calls run in Effect.tryPromise.
import type { SQL } from "bun";
import { Data, Effect, Schedule } from "effect";

export const LEADER_LOCK = "scalia.panel-leader";
export const LEADER_CHECK = Schedule.spaced("5 seconds");
const CHECK_TIMEOUT = "3 seconds";

export class LeadershipLost extends Data.TaggedError("LeadershipLost")<{
  readonly cause: string;
}> {}

const lost = (what: string) => (error: unknown) =>
  new LeadershipLost({
    cause: `${what}: ${error instanceof Error ? error.message : String(error)}`,
  });

// Waits for the lock, then returns the watch: an effect that never succeeds and fails when the lock's session is gone. The
// session is closed with the scope (closing it releases the lock; an unlock would queue behind a lock request still waiting).
export const holdLeadership = Effect.fn("holdLeadership")(function* (
  client: SQL,
  check: Schedule.Schedule<unknown> = LEADER_CHECK,
) {
  const session = yield* Effect.acquireRelease(
    Effect.tryPromise({
      try: () => client.reserve(),
      catch: lost("no session for the leader lock"),
    }),
    (reserved) => Effect.promise(async () => reserved.close()).pipe(Effect.ignore),
  );
  yield* Effect.logInfo("waiting for the panel leader lock: another panel may be active");
  yield* Effect.tryPromise({
    try: () => session`select pg_advisory_lock(hashtext(${LEADER_LOCK}))`,
    catch: lost("the leader lock was not taken"),
  });
  yield* Effect.logInfo("this panel holds the leader lock and serves");
  // The check asks whether this session still holds the lock, not only whether it answers: the client reconnects a session
  // that ended (a Postgres failover or restart), and the new session holds nothing.
  const holds = Effect.tryPromise({
    try: (): Promise<ReadonlyArray<{ readonly held: number }>> =>
      session`select count(*)::int as held from pg_locks
        where locktype = 'advisory' and granted and pid = pg_backend_pid() and objid = hashtext(${LEADER_LOCK})::oid`,
    catch: lost("the leader lock's session ended"),
  }).pipe(
    Effect.flatMap((rows) =>
      rows[0]?.held === 1
        ? Effect.void
        : Effect.fail(
            new LeadershipLost({
              cause: "the leader lock's session ended: the session that answers now holds no lock",
            }),
          ),
    ),
  );
  // A check that does not answer in time counts as lost: a session whose server went away can hang (seen behind the router,
  // whose client timeout is 30 minutes), and a hung check would keep a panel active without its lock.
  const answered = holds.pipe(
    Effect.timeoutOrElse({
      duration: CHECK_TIMEOUT,
      orElse: () =>
        Effect.fail(
          new LeadershipLost({
            cause: `the leader lock's session did not answer within ${CHECK_TIMEOUT}`,
          }),
        ),
    }),
  );
  return answered.pipe(Effect.repeat(check), Effect.andThen(Effect.never));
});
