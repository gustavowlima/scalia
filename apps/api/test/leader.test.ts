import { expect, test } from "bun:test";
import { SQL } from "bun";
import { Effect, Exit, Fiber, Schedule, Scope } from "effect";
import { holdLeadership, LEADER_LOCK } from "@/leader";

// spec panel-leader (FR-001, FR-002): a second panel waits for the leader lock; when the first one's session ends, its watch
// fails (the process exits) and the second takes the lock.
const url = process.env.SCALIA_DB_URL ?? "";

test.skipIf(url === "")(
  "a second panel waits for the lock, and takes it when the first one's session ends",
  async () => {
    const [first, second, admin] = [new SQL(url), new SQL(url), new SQL(url)];
    try {
      const firstScope = await Effect.runPromise(Scope.make());
      const watch = await Effect.runPromise(
        holdLeadership(first, Schedule.spaced("100 millis")).pipe(Scope.provide(firstScope)),
      );
      const watching = Effect.runFork(watch);
      // The second panel waits while the first holds the lock.
      const secondScope = await Effect.runPromise(Scope.make());
      const waiting = Effect.runFork(
        holdLeadership(second, Schedule.spaced("100 millis")).pipe(Scope.provide(secondScope)),
      );
      await Bun.sleep(500);
      expect(waiting.pollUnsafe()).toBeUndefined();
      // The first panel's session ends (as on a Postgres failover): its watch fails.
      await admin`select pg_terminate_backend(pid) from pg_locks where locktype = 'advisory' and objid = hashtext(${LEADER_LOCK})::oid and granted`;
      const ended = await Effect.runPromise(Fiber.await(watching));
      expect(Exit.isFailure(ended)).toBe(true);
      await Effect.runPromise(Scope.close(firstScope, Exit.void));
      // The second panel now holds the lock.
      const taken = await Effect.runPromise(Fiber.await(waiting).pipe(Effect.timeout("5 seconds")));
      expect(Exit.isSuccess(taken)).toBe(true);
      await Effect.runPromise(Scope.close(secondScope, Exit.void));
    } finally {
      await Promise.all([first.close(), second.close(), admin.close()]);
    }
  },
);

// spec panel-leader: the client reconnects a session that ended, and the new session holds nothing. The watch asks whether the
// session holds the lock, so a reconnected session is a lost leadership too.
test.skipIf(url === "")(
  "a session that holds no lock any more fails the watch, even when it still answers",
  async () => {
    const [client, admin] = [new SQL(url), new SQL(url)];
    try {
      const scope = await Effect.runPromise(Scope.make());
      const watch = await Effect.runPromise(
        holdLeadership(client, Schedule.spaced("100 millis")).pipe(Scope.provide(scope)),
      );
      const watching = Effect.runFork(watch);
      await Bun.sleep(300);
      expect(watching.pollUnsafe()).toBeUndefined();
      // The lock goes while the session stays (as when the client reconnects to a new session).
      await admin`select pg_advisory_unlock_all()`;
      await admin`select pg_terminate_backend(pid) from pg_locks where locktype = 'advisory' and objid = hashtext(${LEADER_LOCK})::oid and granted`;
      const ended = await Effect.runPromise(
        Fiber.await(watching).pipe(Effect.timeout("5 seconds")),
      );
      expect(Exit.isFailure(ended)).toBe(true);
      await Effect.runPromise(Scope.close(scope, Exit.void));
    } finally {
      await Promise.all([client.close(), admin.close()]);
    }
  },
);
