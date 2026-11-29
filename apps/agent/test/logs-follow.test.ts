import { expect, test } from "bun:test";
import { Effect, Fiber, Schedule } from "effect";
import { followReplica, followReplicas, LOG_READ_LINES } from "@/logs/follow";
import { LogWindows } from "@/logs/window";
import { ExecLinkError } from "@/net/exec-link";
import { fakeLink } from "./support/fake-link";

// ADR-034: a follower reads its replica's lines through the exec socket and keeps them in the window. The lines are redacted by
// agent-exec before they arrive (no second pass here). A failed read, a refusal included, is retried with the schedule it is
// given, and the replica list starts and stops the followers.

const layers = LogWindows.layer;
const quiet = () => Effect.void;

// Zero-padded times, so the text order is the time order, as podman's RFC 3339 times are within one format.
const stamp = (n: number) => `t${String(n).padStart(4, "0")}`;

test("a follower keeps the lines agent-exec returned: they came back redacted from the exec side", async () => {
  const link = fakeLink({
    logs: () =>
      Effect.succeed([
        { at: "2026-11-28T12:00:00.000000001Z", line: "login with [REDACTED] ok" },
        { at: "2026-11-28T12:00:00.000000002Z", line: "key [REDACTED] leaked" },
      ]),
  }).link;
  const program = Effect.gen(function* () {
    const fiber = yield* Effect.forkChild(
      followReplica("rep-1", {
        link,
        interval: "1 hour",
        retry: Schedule.spaced("1 millis"),
        tick: "1 hour",
        say: quiet,
      }),
    );
    yield* Effect.sleep("30 millis");
    yield* Fiber.interrupt(fiber);
    return yield* (yield* LogWindows).pending("rep-1", 10);
  });
  const lines = await Effect.runPromise(program.pipe(Effect.provide(layers)));
  expect(lines.map((line) => line.line)).toEqual([
    "login with [REDACTED] ok",
    "key [REDACTED] leaked",
  ]);
});

test("a follower restarts after a failed read, with the schedule, and keeps its cursor", async () => {
  const reads: Array<string | undefined> = [];
  const messages: string[] = [];
  const all = [
    { at: "t1", line: "first" },
    { at: "t2", line: "second" },
  ];
  // Like podman, the read returns the lines at or after `since`.
  const link = fakeLink({
    logs: (query) => {
      reads.push(query.since);
      if (reads.length === 1)
        return Effect.fail(new ExecLinkError({ cause: "podman is busy", fix: "retry" }));
      return Effect.succeed(
        all.filter((line) => query.since === undefined || line.at >= query.since),
      );
    },
  }).link;
  const program = Effect.gen(function* () {
    const fiber = yield* Effect.forkChild(
      followReplica("rep-1", {
        link,
        interval: "1 millis",
        retry: Schedule.spaced("1 millis"),
        tick: "1 hour",
        say: (_level, text) => Effect.sync(() => void messages.push(text)),
      }),
    );
    yield* Effect.sleep("60 millis");
    yield* Fiber.interrupt(fiber);
    return yield* (yield* LogWindows).pending("rep-1", 10);
  });
  const lines = await Effect.runPromise(program.pipe(Effect.provide(layers)));
  // The failed read was reported and read again without a cursor; the reads after it follow the cursor.
  expect(messages.some((text) => text.includes("log read of rep-1 failed: podman is busy"))).toBe(
    true,
  );
  expect(reads[1]).toBeUndefined();
  expect(reads[2]).toBe("t2");
  expect(lines.map((line) => line.line)).toEqual(["first", "second"]);
});

test("a refusal of replica.logs (agent-exec has not restored its secrets yet) is retried until the read succeeds", async () => {
  const reads: Array<string | undefined> = [];
  const messages: string[] = [];
  const link = fakeLink({
    logs: (query) => {
      reads.push(query.since);
      if (reads.length <= 2)
        return Effect.fail(
          new ExecLinkError({
            cause: "agent-exec has not restored its secrets since it started",
            fix: "run secrets.restore first; agent-net retries the read",
          }),
        );
      return Effect.succeed([{ at: "t1", line: "ready" }]);
    },
  }).link;
  const program = Effect.gen(function* () {
    const fiber = yield* Effect.forkChild(
      followReplica("rep-1", {
        link,
        interval: "1 hour",
        retry: Schedule.spaced("1 millis"),
        tick: "1 hour",
        say: (_level, text) => Effect.sync(() => void messages.push(text)),
      }),
    );
    yield* Effect.sleep("60 millis");
    yield* Fiber.interrupt(fiber);
    return yield* (yield* LogWindows).pending("rep-1", 10);
  });
  const lines = await Effect.runPromise(program.pipe(Effect.provide(layers)));
  // Each refusal is reported with its fix, and the read is made again: the lines come once the agent-exec is ready.
  expect(
    messages.filter((text) => text.includes("has not restored its secrets since it started")),
  ).toHaveLength(2);
  expect(reads.length).toBeGreaterThanOrEqual(3);
  expect(lines.map((line) => line.line)).toEqual(["ready"]);
});

test("a full read is followed at once by the next read; a short read waits for the interval", async () => {
  // The replica's log, as podman keeps it: lines 1 to 1,003 (the window of the read keeps the newest LOG_READ_LINES).
  const all = Array.from({ length: 1003 }, (_, index) => ({
    at: stamp(index + 1),
    line: `line ${index + 1}`,
  }));
  const reads: Array<{ readonly since: string | undefined; readonly limit: number }> = [];
  const link = fakeLink({
    logs: (query) => {
      reads.push({ since: query.since, limit: query.limit });
      const visible = all.filter((line) => query.since === undefined || line.at >= query.since);
      const reply = visible.slice(-query.limit);
      // Two lines arrive after the first read was answered, so the second read finds them.
      if (reads.length === 1)
        all.push({ at: stamp(1004), line: "line 1004" }, { at: stamp(1005), line: "line 1005" });
      return Effect.succeed(reply);
    },
  }).link;
  const program = Effect.gen(function* () {
    const fiber = yield* Effect.forkChild(
      followReplica("rep-1", {
        link,
        interval: "1 hour",
        retry: Schedule.spaced("1 millis"),
        tick: "1 hour",
        say: quiet,
      }),
    );
    yield* Effect.sleep("30 millis");
    yield* Fiber.interrupt(fiber);
    return yield* (yield* LogWindows).pending("rep-1", 5000);
  });
  const lines = await Effect.runPromise(program.pipe(Effect.provide(layers)));
  // The full read (1,000 lines) was followed at once: the second read is made within the 30 ms, not after the one hour interval.
  expect(reads.length).toBe(2);
  expect(reads.every((read) => read.limit === LOG_READ_LINES)).toBe(true);
  expect(reads[1]?.since).toBe(stamp(1003));
  expect(lines[lines.length - 1]?.line).toBe("line 1005");
});

test("a full read that does not reach the last line held is a gap of unknown size: flagged as missed, never counted", async () => {
  const messages: string[] = [];
  let calls = 0;
  // The first read holds lines 1 to 1,000 (full, so the follower reads again at once). The replica then logged 1,001 to 1,003
  // and the next read's reply starts at 1,003: 1,001 and 1,002 were not read.
  const held = Array.from({ length: LOG_READ_LINES }, (_, index) => ({
    at: stamp(index + 1),
    line: `held ${index + 1}`,
  }));
  const late = Array.from({ length: LOG_READ_LINES }, (_, index) => ({
    at: stamp(index + 1003),
    line: `late ${index + 1003}`,
  }));
  const link = fakeLink({
    logs: (query) => {
      calls += 1;
      if (calls === 1) return Effect.succeed(held);
      return Effect.succeed(
        late
          .filter((line) => query.since === undefined || line.at >= query.since)
          .slice(-query.limit),
      );
    },
  }).link;
  const program = Effect.gen(function* () {
    const fiber = yield* Effect.forkChild(
      followReplica("rep-1", {
        link,
        interval: "1 hour",
        retry: Schedule.spaced("1 millis"),
        tick: "1 hour",
        say: (_level, text) => Effect.sync(() => void messages.push(text)),
      }),
    );
    yield* Effect.sleep("30 millis");
    yield* Fiber.interrupt(fiber);
    const windows = yield* LogWindows;
    return {
      unreported: yield* windows.unreported("rep-1"),
      missed: yield* windows.unreportedMissed("rep-1"),
    };
  });
  const result = await Effect.runPromise(program.pipe(Effect.provide(layers)));
  expect(messages.some((text) => text.includes("may be missing"))).toBe(true);
  // The warning says the number is unknown: no count is given for the gap.
  expect(messages.some((text) => text.includes("their exact number is unknown"))).toBe(true);
  // 1,000 lines the window cut before the panel had them are the exact count; the gap is only the flag. The count was 1,001
  // before: the gap was added to the exact count as one line, which the read cannot know.
  expect(result.unreported).toBe(1000);
  expect(result.missed).toBe(1);
});

test("a full reply that starts with the cursor's line is not a gap, even when it is exactly the limit", async () => {
  const messages: string[] = [];
  let calls = 0;
  // The first read holds lines 1 to 1,000 (full, so the follower reads again at once). The replica then logged 999 more lines
  // (1,001 to 1,999). The second read asks since the cursor's line (1,000); its reply is exactly the limit and starts with that
  // line, so every line after it was read and nothing is missed.
  const held = Array.from({ length: LOG_READ_LINES }, (_, index) => ({
    at: stamp(index + 1),
    line: `held ${index + 1}`,
  }));
  const next = Array.from({ length: LOG_READ_LINES - 1 }, (_, index) => ({
    at: stamp(index + 1001),
    line: `next ${index + 1001}`,
  }));
  const all = [...held, ...next];
  const link = fakeLink({
    logs: (query) => {
      calls += 1;
      if (calls === 1) return Effect.succeed(held);
      return Effect.succeed(
        all
          .filter((line) => query.since === undefined || line.at >= query.since)
          .slice(-query.limit),
      );
    },
  }).link;
  const program = Effect.gen(function* () {
    const fiber = yield* Effect.forkChild(
      followReplica("rep-1", {
        link,
        interval: "1 hour",
        retry: Schedule.spaced("1 millis"),
        tick: "1 hour",
        say: (_level, text) => Effect.sync(() => void messages.push(text)),
      }),
    );
    yield* Effect.sleep("30 millis");
    yield* Fiber.interrupt(fiber);
    const windows = yield* LogWindows;
    return {
      pending: yield* windows.pending("rep-1", 5000),
      missed: yield* windows.unreportedMissed("rep-1"),
    };
  });
  const result = await Effect.runPromise(program.pipe(Effect.provide(layers)));
  expect(messages.some((text) => text.includes("may be missing"))).toBe(false);
  expect(result.missed).toBe(0);
  // The newest line of the 1,999 is the last one read: the reply reached it, so each new line was taken once.
  expect(result.pending[result.pending.length - 1]?.line).toBe("next 1999");
  expect(result.pending[result.pending.length - 1]?.seq).toBe(1999);
});

test("the replica list starts a follower for each replica and stops the one that left", async () => {
  let listed: string[] = ["rep-1"];
  const reads: string[] = [];
  const link = fakeLink({
    logs: (query) => {
      reads.push(query.replicaId);
      return Effect.succeed([{ at: `t${reads.length}`, line: `${query.replicaId} line` }]);
    },
  }).link;
  const watched = {
    ...link,
    replicas: () => Effect.sync(() => listed.map((id) => ({ id, image: "img" }))),
  };
  const program = Effect.gen(function* () {
    const fiber = yield* Effect.forkChild(
      followReplicas({
        link: watched,
        interval: "1 millis",
        retry: Schedule.spaced("1 millis"),
        tick: "2 millis",
        say: quiet,
      }),
    );
    yield* Effect.sleep("20 millis");
    listed = ["rep-2"];
    yield* Effect.sleep("20 millis");
    const mark = reads.length;
    yield* Effect.sleep("30 millis");
    yield* Fiber.interrupt(fiber);
    return { mark, after: reads.slice(mark) };
  });
  const result = await Effect.runPromise(program.pipe(Effect.provide(layers)));
  expect(reads).toContain("rep-1");
  expect(reads).toContain("rep-2");
  // Once rep-1 has left the list, only rep-2 is read.
  expect(result.after.length).toBeGreaterThan(0);
  expect(result.after.every((id) => id === "rep-2")).toBe(true);
});
