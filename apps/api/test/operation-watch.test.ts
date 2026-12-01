import { expect, test } from "bun:test";
import { Duration, Effect, Exit, Schedule, Stream } from "effect";
import { Headers } from "effect/http";
import { operationWatchProcedures } from "@/rpc/operation-watch";
import type { Principal } from "@/rpc/ports";
import { createInMemoryStore } from "@/rpc/store";

// T044: operation.watch streams each phase change of an operation and ends when it is done or rolled back.
const principals: Record<string, Principal> = {
  "tok-owner": { userId: "usr_owner", recentMfaAt: null },
  "tok-stranger": { userId: "usr_stranger", recentMfaAt: null },
};
const authenticator = { authenticate: async (token: string) => principals[token] ?? null };

const seed = async () => {
  const store = createInMemoryStore();
  await store.members.put({
    id: "m1",
    userId: "usr_owner",
    scopeType: "org",
    scopeId: "org_acme",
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
    envId: "env_prod",
    scope: { scopeType: "project", scopeId: "prj_web" },
  });
  await store.operations.put({
    id: "op1",
    kind: "deploy",
    targetId: "svc_web",
    phase: "pending",
    completedSteps: [],
  });
  return store;
};

const watch = (store: Awaited<ReturnType<typeof seed>>, token: string) =>
  operationWatchProcedures(store, authenticator, Schedule.spaced(Duration.millis(20)))[
    "operation.watch"
  ](
    { operationId: "op1" },
    // The handler reads only the headers of its options; the rest of the RPC server context is not used here.
    { headers: Headers.fromInput({ authorization: `Bearer ${token}` }) } as never,
  );

test("each phase change is one event, and the stream ends when the operation is done", async () => {
  const store = await seed();
  const phases = [
    { phase: "scaling_new", completedSteps: [] },
    { phase: "health_wait", completedSteps: ["scaleNew"] },
    { phase: "done", completedSteps: ["scaleNew", "awaitHealth", "shiftTraffic"] },
  ] as const;
  const advance = Effect.forEach(phases, (next) =>
    Effect.sleep(Duration.millis(60)).pipe(
      Effect.andThen(
        Effect.promise(() =>
          store.operations.put({
            id: "op1",
            kind: "deploy",
            targetId: "svc_web",
            ...next,
            completedSteps: [...next.completedSteps],
          }),
        ),
      ),
    ),
  );
  const [events] = await Effect.runPromise(
    Effect.all([Stream.runCollect(watch(store, "tok-owner")), advance], {
      concurrency: "unbounded",
    }),
  );
  expect([...events].map((event) => `${event.phase}/${event.step}`)).toEqual([
    "pending/pending",
    "scaling_new/pending",
    "health_wait/scaleNew",
    "done/shiftTraffic",
  ]);
});

test("a caller without access to the operation's service is refused", async () => {
  const store = await seed();
  const exit = await Effect.runPromise(
    Effect.exit(Stream.runCollect(watch(store, "tok-stranger"))),
  );
  expect(Exit.isFailure(exit)).toBe(true);
});

// Bug deploy-failure-cause: the events carried no cause, so a client could only guess why an operation rolled back. The
// event of an operation that did not complete carries the cause and fix the engine recorded.
test("the event of a rolled-back operation carries the cause and fix the panel recorded", async () => {
  const store = await seed();
  const error = { cause: "Step scaleNew failed: no signature verifies", fix: "Sign the image" };
  await store.operations.put({
    id: "op1",
    kind: "deploy",
    targetId: "svc_web",
    phase: "rolled_back",
    completedSteps: [],
    error,
  });
  const events = await Effect.runPromise(Stream.runCollect(watch(store, "tok-owner")));
  expect([...events]).toEqual([
    {
      operationId: "op1",
      phase: "rolled_back",
      step: "pending",
      error,
      phaseTimes: expect.any(Object),
    },
  ]);
});

// Each event carries when every phase began, so a client shows how long each one took.
test("the events carry the start time of each phase the operation went through @002-web @phase-times", async () => {
  const store = await seed();
  const put = (phase: "scaling_new" | "done", completedSteps: Array<"scaleNew">) =>
    Effect.promise(() =>
      store.operations.put({
        id: "op1",
        kind: "deploy",
        targetId: "svc_web",
        phase,
        completedSteps,
      }),
    );
  const advance = Effect.sleep(Duration.millis(60)).pipe(
    Effect.andThen(put("scaling_new", [])),
    Effect.andThen(Effect.sleep(Duration.millis(60))),
    Effect.andThen(
      Effect.promise(() =>
        store.operations.put({
          id: "op1",
          kind: "deploy",
          targetId: "svc_web",
          phase: "done",
          completedSteps: ["scaleNew", "awaitHealth", "shiftTraffic"],
        }),
      ),
    ),
  );
  const [events] = await Effect.runPromise(
    Effect.all([Stream.runCollect(watch(store, "tok-owner")), advance], {
      concurrency: "unbounded",
    }),
  );
  const last = [...events].at(-1);
  expect(Object.keys(last?.phaseTimes ?? {})).toEqual(["pending", "scaling_new", "done"]);
});
