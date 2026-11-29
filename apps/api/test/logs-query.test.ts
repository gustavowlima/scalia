import { expect, test } from "bun:test";
import { Cause, Effect, Exit, Fiber, Schedule, Stream } from "effect";
import { Headers } from "effect/http";
import { mockAudit } from "evlog";
import { AgentHub, LOG_WINDOW_LINES } from "@/agent/hub";
import { replicaOnVm } from "@/agent/rpc";
import type { ProcedureTag } from "@/authz/procedures";
import { buildHandlers, defaultPorts } from "@/rpc/handlers";
import type { Principal } from "@/rpc/ports";
import { createInMemoryStore, type Store } from "@/rpc/store";
import { webLogProcedures } from "@/rpc/web-logs";

// 002-web FR-023 (ADR-034): logs.query reads the lines each replica's agent holds. Nothing is stored in the panel: the
// window is the agent hub's, bounded, and a replica on a silent VM is refused with cause and fix.

const principals: Record<string, Principal> = {
  "tok-owner": { userId: "usr_owner", recentMfaAt: null },
  "tok-other": { userId: "usr_other", recentMfaAt: null },
};
const authenticator = { authenticate: async (token: string) => principals[token] ?? null };

const RELEASE_ID = "5f1c2a3e-7b8d-4e9f-8a0b-1c2d3e4f5a6b";
const REPLICA_ID = `${RELEASE_ID}-0`;

const seed = async (lastSeenAt: string): Promise<Store> => {
  const store = createInMemoryStore();
  await store.members.put({
    id: "mem_owner",
    userId: "usr_owner",
    scopeType: "org",
    scopeId: "org_acme",
    role: "owner",
  });
  await store.members.put({
    id: "mem_other",
    userId: "usr_other",
    scopeType: "org",
    scopeId: "org_other",
    role: "owner",
  });
  await store.projects.put({ id: "prj_web", orgId: "org_acme", name: "Web", slug: "web" });
  await store.environments.put({
    id: "env_prod",
    projectId: "prj_web",
    name: "production",
    kind: "standard",
  });
  await store.services.put({
    id: "svc_web",
    scope: { scopeType: "project", scopeId: "prj_web" },
    envId: "env_prod",
    name: "web",
    port: 8080,
    replicas: 1,
    exposed: true,
  });
  await store.releases.put({
    id: RELEASE_ID,
    serviceId: "svc_web",
    number: 3,
    imageDigest: `sha256:${"a".repeat(64)}`,
    status: "live",
  });
  await store.vms.put({
    id: "vm_1",
    orgId: "org_acme",
    name: "vm-1",
    roles: ["worker"],
    state: "ready",
    lastSeenAt,
  });
  await store.replicas.put({ id: REPLICA_ID, vmId: "vm_1" });
  return store;
};

const hub = () =>
  Effect.runPromise(
    Effect.gen(function* () {
      return yield* AgentHub;
    }).pipe(Effect.provide(AgentHub.layer)),
  );

const query = (store: Store, read: AgentHubLike["readLogs"], token: string, payload: unknown) =>
  Effect.runPromiseExit(
    (
      buildHandlers(store, { ...defaultPorts, authenticator, logs: { read } })[
        "logs.query"
      ] as unknown as (
        payload: unknown,
        options: { headers: ReturnType<typeof Headers.fromInput> },
      ) => Effect.Effect<unknown, unknown>
    )(payload, {
      headers: Headers.fromInput({ authorization: `Bearer ${token}` }),
    }),
  );
type AgentHubLike = Pick<Awaited<ReturnType<typeof hub>>, "readLogs">;
void (null as unknown as ProcedureTag);
void mockAudit;

// Lines are stamped relative to now, inside the default one-hour window of logs.query, so the test does not depend on the clock.
const RECENT_BASE_MS = Date.now() - 30 * 60 * 1000;
const recentAt = (second: number) => new Date(RECENT_BASE_MS + second * 1000).toISOString();
const fresh = () => new Date().toISOString();

test("logs.query returns the lines the agent pushed, tagged with service, release and replica @002-web @FR-023", async () => {
  const agent = await hub();
  await Effect.runPromise(
    agent.pushLogs(REPLICA_ID, [
      { at: recentAt(2), line: "second" },
      { at: recentAt(1), line: "first" },
    ]),
  );
  const store = await seed(fresh());
  const exit = await query(store, agent.readLogs, "tok-owner", { serviceId: "svc_web" });
  expect(Exit.isSuccess(exit)).toBe(true);
  if (!Exit.isSuccess(exit)) return;
  expect(exit.value).toEqual([
    {
      serviceId: "svc_web",
      releaseNumber: 3,
      replicaId: REPLICA_ID,
      at: recentAt(1),
      line: "first",
      seq: 2,
    },
    {
      serviceId: "svc_web",
      releaseNumber: 3,
      replicaId: REPLICA_ID,
      at: recentAt(2),
      line: "second",
      seq: 1,
    },
  ]);
});

test("logs.query refuses a replica whose VM is not answering, with cause and fix @002-web @FR-023", async () => {
  const agent = await hub();
  const store = await seed(new Date(Date.now() - 5 * 60_000).toISOString());
  const exit = await query(store, agent.readLogs, "tok-owner", { serviceId: "svc_web" });
  expect(Exit.isFailure(exit)).toBe(true);
  const error = Exit.isFailure(exit) ? Cause.squash(exit.cause) : undefined;
  expect(error).toMatchObject({
    _tag: "Conflict",
    cause: expect.stringContaining("not answering"),
    fix: expect.stringContaining("Wait until the server shows Online again"),
  });
});

test("logs.query refuses an unknown replica id and a stranger @002-web @FR-023", async () => {
  const agent = await hub();
  const store = await seed(fresh());
  const unknown = await query(store, agent.readLogs, "tok-owner", {
    serviceId: "svc_web",
    replicaId: `${RELEASE_ID}-9`,
  });
  expect(Exit.isFailure(unknown)).toBe(true);
  expect(Exit.isFailure(unknown) ? unknown.cause.toString() : "").toContain("NotFound");
  const stranger = await query(store, agent.readLogs, "tok-other", { serviceId: "svc_web" });
  expect(Exit.isFailure(stranger)).toBe(true);
});

test("the window keeps only the newest lines and filters by time @002-web @FR-023", async () => {
  const agent = await hub();
  const lines = Array.from({ length: LOG_WINDOW_LINES + 5 }, (_, index) => ({
    at: new Date(Date.UTC(2026, 10, 28, 10, 0, index)).toISOString(),
    line: `line ${index}`,
  }));
  await Effect.runPromise(agent.pushLogs("rep-window", lines));
  const kept = await Effect.runPromise(agent.readLogs("rep-window", {}));
  expect(kept.length).toBe(LOG_WINDOW_LINES);
  expect(kept[0]?.line).toBe("line 5");
  const since = await Effect.runPromise(
    agent.readLogs("rep-window", { since: lines[LOG_WINDOW_LINES]?.at }),
  );
  expect(since.map((line) => line.line)).toEqual([
    "line 1000",
    "line 1001",
    "line 1002",
    "line 1003",
    "line 1004",
  ]);
});

test("an agent pushes lines only for replicas recorded on its own VM @002-web @FR-023", async () => {
  const store = await seed(fresh());
  expect(await replicaOnVm(store, REPLICA_ID, "vm_1")).toBe(true);
  expect(await replicaOnVm(store, REPLICA_ID, "vm_2")).toBe(false);
  expect(await replicaOnVm(store, "not-a-replica", "vm_1")).toBe(false);
});

// 002-web FR-033: the replica's release (from its id) names its service, so a VM lists the services it runs.
test("vm.services lists the services with a replica on the VM, with the release's status @002-web @FR-033", async () => {
  const store = await seed(fresh());
  await store.replicas.put({ id: `${RELEASE_ID}-1`, vmId: "vm_2" });
  const handlers = buildHandlers(store, { ...defaultPorts, authenticator });
  const exit = await Effect.runPromiseExit(
    (
      handlers["vm.services"] as unknown as (
        payload: unknown,
        options: { headers: ReturnType<typeof Headers.fromInput> },
      ) => Effect.Effect<unknown, unknown>
    )({ vmId: "vm_1" }, { headers: Headers.fromInput({ authorization: "Bearer tok-owner" }) }),
  );
  // The Services tab fields (T047): the seed has no other worker, so the drain preview refuses the move with the
  // planner's cause and fix. totalReplicas counts the replica on vm_2 too.
  expect(Exit.isSuccess(exit) && exit.value).toEqual([
    {
      serviceId: "svc_web",
      name: "web",
      project: "Web",
      environment: "production",
      replicas: 1,
      totalReplicas: 2,
      status: "live",
      movable: false,
      moveBlock: {
        cause: "no worker VM outside the drain set can take the replicas",
        fix: "Add a worker VM, or cancel the drain",
      },
    },
  ]);
});

// T047 drain preview: with another worker in the organization, the service's replica can move, so the preview is movable.
test("vm.services marks a service movable when another worker can take its replicas @002-web @FR-033", async () => {
  const store = await seed(fresh());
  await store.vms.put({
    id: "vm_2",
    orgId: "org_acme",
    name: "vm-2",
    roles: ["worker"],
    state: "ready",
  });
  const handlers = buildHandlers(store, { ...defaultPorts, authenticator });
  const exit = await Effect.runPromiseExit(
    (
      handlers["vm.services"] as unknown as (
        payload: unknown,
        options: { headers: ReturnType<typeof Headers.fromInput> },
      ) => Effect.Effect<unknown, unknown>
    )({ vmId: "vm_1" }, { headers: Headers.fromInput({ authorization: "Bearer tok-owner" }) }),
  );
  expect(Exit.isSuccess(exit) && exit.value).toEqual([
    {
      serviceId: "svc_web",
      name: "web",
      project: "Web",
      environment: "production",
      replicas: 1,
      totalReplicas: 1,
      status: "live",
      movable: true,
    },
  ]);
});

// 002-web FR-023 (ADR-034): logs.tail yields the lines after its start, then each new line as the agent pushes it. It polls
// the same window with a sequence cursor, so a line is yielded once and a refused replica ends the stream with cause and fix.
test("logs.query returns at most 100 of the newest lines @002-web @FR-023", async () => {
  const agent = await hub();
  const store = await seed(fresh());
  const at = (ms: number) => new Date(Date.now() - 60_000 + ms).toISOString();
  await Effect.runPromise(
    agent.pushLogs(
      REPLICA_ID,
      Array.from({ length: 300 }, (_, index) => ({ at: at(index), line: `line ${index}` })),
    ),
  );
  const exit = await query(store, agent.readLogs, "tok-owner", { serviceId: "svc_web" });
  expect(Exit.isSuccess(exit)).toBe(true);
  // The handler answers an array of LogLine on success (logs.query's success schema).
  const lines = Exit.isSuccess(exit)
    ? (exit.value as ReadonlyArray<{ readonly line: string }>)
    : [];
  expect(lines.length).toBe(100);
  expect(lines[lines.length - 1]?.line).toBe("line 299");
});

test("logs.tail takes each line once when two lines share a time and the window evicts between two polls @002-web @FR-023", async () => {
  const agent = await hub();
  const store = await seed(fresh());
  const at = (ms: number) => new Date(Date.now() - 60_000 + ms).toISOString();
  await Effect.runPromise(
    agent.pushLogs(REPLICA_ID, [
      { at: at(1000), line: "first" },
      { at: at(1000), line: "second" },
    ]),
  );
  const stream = tail(
    store,
    agent.readLogs,
    "tok-owner",
    { serviceId: "svc_web", since: at(0) },
    Schedule.spaced("10 millis"),
  );
  const names = await Effect.runPromise(
    Effect.gen(function* () {
      const fiber = yield* Effect.forkChild(
        Stream.runCollect(Stream.takeUntil(stream, (line) => line.line === "third")),
      );
      // The first polls take "first" and "second"; then the window cuts them, and "third" (same time) is pushed.
      yield* Effect.sleep("50 millis");
      yield* agent.pushLogs(
        REPLICA_ID,
        Array.from({ length: LOG_WINDOW_LINES }, (_, index) => ({
          at: at(1000),
          line: `filler ${index}`,
        })),
      );
      yield* agent.pushLogs(REPLICA_ID, [{ at: at(1000), line: "third" }]);
      const collected = yield* Fiber.join(fiber);
      return Array.from(collected, (line) => line.line);
    }),
  );
  expect(names.filter((name) => name === "first")).toEqual(["first"]);
  expect(names.filter((name) => name === "second")).toEqual(["second"]);
  expect(names.filter((name) => name === "third")).toEqual(["third"]);
  expect(names[names.length - 1]).toBe("third");
  // Nothing repeats: every line the tail yielded is a different line.
  expect(new Set(names).size).toBe(names.length);
});

test("logs.tail ends with the denial at the first poll after the membership is removed @002-web @FR-023", async () => {
  const agent = await hub();
  const store = await seed(fresh());
  const at = (ms: number) => new Date(Date.now() - 60_000 + ms).toISOString();
  await Effect.runPromise(agent.pushLogs(REPLICA_ID, [{ at: at(1000), line: "first" }]));
  const stream = tail(
    store,
    agent.readLogs,
    "tok-owner",
    { serviceId: "svc_web", since: at(0) },
    Schedule.spaced("10 millis"),
  );
  const exit = await Effect.runPromise(
    Effect.gen(function* () {
      const fiber = yield* Effect.forkChild(Stream.runCollect(stream));
      yield* Effect.sleep("50 millis");
      yield* Effect.promise(() => store.members.remove("mem_owner"));
      yield* agent.pushLogs(REPLICA_ID, [{ at: at(2000), line: "after" }]);
      return yield* Fiber.await(fiber);
    }),
  );
  // The stream ended with the refusal, so the line pushed after the removal was never yielded.
  expect(Exit.isFailure(exit)).toBe(true);
  const error = Exit.isFailure(exit) ? Cause.squash(exit.cause) : undefined;
  expect(error).toMatchObject({ _tag: "Forbidden" });
});

type TailLine = {
  readonly serviceId: string;
  readonly releaseNumber: number;
  readonly replicaId: string;
  readonly at: string;
  readonly line: string;
  readonly seq?: number;
};

const tail = (
  store: Store,
  read: AgentHubLike["readLogs"],
  token: string,
  payload: unknown,
  poll: Schedule.Schedule<number>,
) =>
  (
    webLogProcedures(store, authenticator, { read }, poll)["logs.tail"] as unknown as (
      payload: unknown,
      options: { headers: ReturnType<typeof Headers.fromInput> },
    ) => Stream.Stream<TailLine, unknown>
  )(payload, { headers: Headers.fromInput({ authorization: `Bearer ${token}` }) });

test("logs.tail yields the lines since its start, then each line pushed while it is connected @002-web @FR-023", async () => {
  const agent = await hub();
  const store = await seed(fresh());
  // Times a minute back, so the window from `since` to now is open when the test runs.
  const at = (ms: number) => new Date(Date.now() - 60_000 + ms).toISOString();
  await Effect.runPromise(
    agent.pushLogs(REPLICA_ID, [
      { at: at(1000), line: "first" },
      { at: at(2000), line: "second" },
    ]),
  );
  const stream = tail(
    store,
    agent.readLogs,
    "tok-owner",
    { serviceId: "svc_web", since: at(0) },
    Schedule.spaced("10 millis"),
  );
  const lines = await Effect.runPromise(
    Effect.gen(function* () {
      const fiber = yield* Effect.forkChild(Stream.runCollect(Stream.take(stream, 3)));
      yield* Effect.sleep("50 millis");
      yield* agent.pushLogs(REPLICA_ID, [{ at: at(3000), line: "third" }]);
      return yield* Fiber.join(fiber);
    }),
  );
  expect(lines.map((line) => line.line)).toEqual(["first", "second", "third"]);
  expect(lines[0]).toMatchObject({ serviceId: "svc_web", releaseNumber: 3, replicaId: REPLICA_ID });
});

test("logs.tail ends with the refusal of a replica whose VM is not answering @002-web @FR-023", async () => {
  const agent = await hub();
  const store = await seed(new Date(Date.now() - 5 * 60_000).toISOString());
  const exit = await Effect.runPromiseExit(
    Stream.runCollect(
      tail(
        store,
        agent.readLogs,
        "tok-owner",
        { serviceId: "svc_web" },
        Schedule.spaced("10 millis"),
      ),
    ),
  );
  expect(Exit.isFailure(exit)).toBe(true);
  const error = Exit.isFailure(exit) ? Cause.squash(exit.cause) : undefined;
  expect(error).toMatchObject({
    _tag: "Conflict",
    cause: expect.stringContaining("not answering"),
    fix: expect.stringContaining("Wait until the server shows Online again"),
  });
});

test("logs.tail refuses a stranger before any line is read @002-web @FR-023", async () => {
  const agent = await hub();
  const store = await seed(fresh());
  const exit = await Effect.runPromiseExit(
    Stream.runCollect(
      tail(
        store,
        agent.readLogs,
        "tok-other",
        { serviceId: "svc_web" },
        Schedule.spaced("10 millis"),
      ),
    ),
  );
  expect(Exit.isFailure(exit)).toBe(true);
});

// 002-web FR-023: a reconnect sends `after` (the sequence of the last line the client holds for its replica) and resumes exactly
// after it. Without `after` the tail reads from `since`, as before.
test("logs.tail resumes after the sequence the client holds, and each line carries its sequence @002-web @FR-023", async () => {
  const agent = await hub();
  const store = await seed(fresh());
  const at = (ms: number) => new Date(Date.now() - 60_000 + ms).toISOString();
  await Effect.runPromise(
    agent.pushLogs(REPLICA_ID, [
      { at: at(1000), line: "first" },
      { at: at(2000), line: "second" },
      { at: at(3000), line: "third" },
    ]),
  );
  // `since` covers all three lines, so only `after` can drop "first" (sequence 1).
  const stream = tail(
    store,
    agent.readLogs,
    "tok-owner",
    { serviceId: "svc_web", replicaId: REPLICA_ID, since: at(0), after: 1 },
    Schedule.spaced("10 millis"),
  );
  const lines = await Effect.runPromise(Stream.runCollect(Stream.take(stream, 2)));
  expect(Array.from(lines, (line) => [line.line, line.seq])).toEqual([
    ["second", 2],
    ["third", 3],
  ]);
});

test("logs.tail without after reads from since, and yields each line with its sequence @002-web @FR-023", async () => {
  const agent = await hub();
  const store = await seed(fresh());
  const at = (ms: number) => new Date(Date.now() - 60_000 + ms).toISOString();
  await Effect.runPromise(
    agent.pushLogs(REPLICA_ID, [
      { at: at(1000), line: "first" },
      { at: at(2000), line: "second" },
    ]),
  );
  const stream = tail(
    store,
    agent.readLogs,
    "tok-owner",
    { serviceId: "svc_web", replicaId: REPLICA_ID, since: at(0) },
    Schedule.spaced("10 millis"),
  );
  const lines = await Effect.runPromise(Stream.runCollect(Stream.take(stream, 2)));
  expect(Array.from(lines, (line) => [line.line, line.seq])).toEqual([
    ["first", 1],
    ["second", 2],
  ]);
});

test("logs.tail refuses after without replicaId, since a sequence belongs to one replica @002-web @FR-023", async () => {
  const agent = await hub();
  const store = await seed(fresh());
  const exit = await Effect.runPromiseExit(
    Stream.runCollect(
      tail(
        store,
        agent.readLogs,
        "tok-owner",
        { serviceId: "svc_web", after: 1 },
        Schedule.spaced("10 millis"),
      ),
    ),
  );
  expect(Exit.isFailure(exit)).toBe(true);
  const error = Exit.isFailure(exit) ? Cause.squash(exit.cause) : undefined;
  expect(error).toMatchObject({ _tag: "ValidationError", field: "after" });
});

test("logs.tail ends with the refusal of a token revoked between two polls @002-web @FR-023", async () => {
  const agent = await hub();
  const store = await seed(fresh());
  const at = (ms: number) => new Date(Date.now() - 60_000 + ms).toISOString();
  // A revocable authenticator: the token is valid until the test deletes it.
  const live = new Map(Object.entries(principals));
  const revocable = { authenticate: async (token: string) => live.get(token) ?? null };
  await Effect.runPromise(agent.pushLogs(REPLICA_ID, [{ at: at(1000), line: "first" }]));
  const stream = (
    webLogProcedures(store, revocable, { read: agent.readLogs }, Schedule.spaced("10 millis"))[
      "logs.tail"
    ] as unknown as (
      payload: unknown,
      options: { headers: ReturnType<typeof Headers.fromInput> },
    ) => Stream.Stream<TailLine, unknown>
  )(
    { serviceId: "svc_web", since: at(0) },
    { headers: Headers.fromInput({ authorization: "Bearer tok-owner" }) },
  );
  const exit = await Effect.runPromise(
    Effect.gen(function* () {
      const fiber = yield* Effect.forkChild(Stream.runCollect(stream));
      yield* Effect.sleep("50 millis");
      live.delete("tok-owner");
      yield* agent.pushLogs(REPLICA_ID, [{ at: at(2000), line: "after" }]);
      return yield* Fiber.await(fiber);
    }),
  );
  expect(Exit.isFailure(exit)).toBe(true);
  const error = Exit.isFailure(exit) ? Cause.squash(exit.cause) : undefined;
  expect(error).toMatchObject({ _tag: "Unauthenticated" });
});

// After a panel restart the window numbers from 1 again, so a client that holds a later sequence would have its new lines hidden.
test("logs.tail refuses an after the window never numbered, with cause and fix @002-web @FR-023", async () => {
  const agent = await hub();
  const store = await seed(fresh());
  const at = (ms: number) => new Date(Date.now() - 60_000 + ms).toISOString();
  await Effect.runPromise(
    agent.pushLogs(REPLICA_ID, [
      { at: at(1000), line: "first" },
      { at: at(2000), line: "second" },
    ]),
  );
  const exit = await Effect.runPromiseExit(
    Stream.runCollect(
      tail(
        store,
        agent.readLogs,
        "tok-owner",
        { serviceId: "svc_web", replicaId: REPLICA_ID, since: at(0), after: 5 },
        Schedule.spaced("10 millis"),
      ),
    ),
  );
  expect(Exit.isFailure(exit)).toBe(true);
  const error = Exit.isFailure(exit) ? Cause.squash(exit.cause) : undefined;
  expect(error).toMatchObject({
    _tag: "Conflict",
    cause: expect.stringContaining("only up to sequence 2, not 5"),
    fix: expect.stringContaining("Reload the logs to start again from the current window"),
  });
});

test("logs.tail resumes at the newest line the window holds, the normal caught-up reconnect @002-web @FR-023", async () => {
  const agent = await hub();
  const store = await seed(fresh());
  const at = (ms: number) => new Date(Date.now() - 60_000 + ms).toISOString();
  await Effect.runPromise(
    agent.pushLogs(REPLICA_ID, [
      { at: at(1000), line: "first" },
      { at: at(2000), line: "second" },
    ]),
  );
  const stream = tail(
    store,
    agent.readLogs,
    "tok-owner",
    { serviceId: "svc_web", replicaId: REPLICA_ID, since: at(0), after: 2 },
    Schedule.spaced("10 millis"),
  );
  const lines = await Effect.runPromise(
    Effect.gen(function* () {
      const fiber = yield* Effect.forkChild(Stream.runCollect(Stream.take(stream, 1)));
      yield* Effect.sleep("30 millis");
      yield* agent.pushLogs(REPLICA_ID, [{ at: at(3000), line: "third" }]);
      return yield* Fiber.join(fiber);
    }),
  );
  expect(Array.from(lines, (line) => [line.line, line.seq])).toEqual([["third", 3]]);
});
