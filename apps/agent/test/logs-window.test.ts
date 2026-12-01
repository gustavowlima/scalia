import { expect, test } from "bun:test";
import { Effect } from "effect";
import { takeFresh } from "@/logs/follow";
import {
  acknowledged,
  appendLines,
  EMPTY_WINDOW,
  LOG_WINDOW_LINES,
  LogWindows,
  pendingLines,
} from "@/logs/window";

// ADR-034 / 002-web FR-023: the agent holds the newest 1,000 lines of each replica, in memory, and numbers them.

const numbered = (count: number, from = 0) =>
  Array.from({ length: count }, (_, index) => ({
    at: `t${from + index}`,
    line: `line ${from + index}`,
  }));

test("the window keeps the newest 1,000 lines and drops the oldest", () => {
  const window = appendLines(EMPTY_WINDOW, numbered(1500), 1);
  expect(window.lines.length).toBe(LOG_WINDOW_LINES);
  expect(window.lines[0]?.line).toBe("line 500");
  expect(window.lines[window.lines.length - 1]?.line).toBe("line 1499");
  expect(window.nextSeq).toBe(1501);
});

test("lines are numbered in order across appends", () => {
  const first = appendLines(EMPTY_WINDOW, numbered(3), 1);
  const second = appendLines(first, numbered(2, 3), 2);
  expect(second.lines.map((line) => line.seq)).toEqual([1, 2, 3, 4, 5]);
});

test("pending lines are those after the acknowledged sequence, at most the limit", () => {
  const window = acknowledged(appendLines(EMPTY_WINDOW, numbered(5), 1), 2, 0);
  expect(pendingLines(window, 2).map((line) => line.seq)).toEqual([3, 4]);
  expect(pendingLines(acknowledged(window, 1, 0), 10).map((line) => line.seq)).toEqual([3, 4, 5]);
});

test("the cursor takes only the lines after it, even when the time repeats", () => {
  const first = takeFresh(undefined, [
    { at: "t1", line: "a" },
    { at: "t2", line: "b" },
    { at: "t2", line: "c" },
  ]);
  expect(first.fresh.map((line) => line.line)).toEqual(["a", "b", "c"]);
  expect(first.cursor).toEqual({ at: "t2", seen: 2 });
  // podman's --since includes the cursor's time: the two lines already taken come again, the new one is fresh.
  const next = takeFresh(first.cursor, [
    { at: "t2", line: "b" },
    { at: "t2", line: "c" },
    { at: "t3", line: "d" },
  ]);
  expect(next.fresh.map((line) => line.line)).toEqual(["d"]);
  expect(next.cursor).toEqual({ at: "t3", seen: 1 });
});

test("a full reply that does not reach the cursor's line is a gap; a short reply or one that reaches it is not", () => {
  const cursor = { at: "t2", seen: 1 };
  const reaching = [
    { at: "t2", line: "b" },
    { at: "t3", line: "c" },
  ];
  expect(takeFresh(cursor, reaching, 2).gap).toBe(false);
  expect(takeFresh(cursor, [{ at: "t5", line: "x" }], 2).gap).toBe(false);
  // Full (2 lines) and the first line is after the cursor: lines between were not read.
  expect(
    takeFresh(
      cursor,
      [
        { at: "t4", line: "x" },
        { at: "t5", line: "y" },
      ],
      2,
    ).gap,
  ).toBe(true);
  // Without a cursor (the first read) there is nothing to miss.
  expect(
    takeFresh(
      undefined,
      [
        { at: "t4", line: "x" },
        { at: "t5", line: "y" },
      ],
      2,
    ).gap,
  ).toBe(false);
});

test("lines cut before the panel acknowledged them are lost; lines the panel holds are not", () => {
  const acked = acknowledged(appendLines(EMPTY_WINDOW, numbered(1000), 1), 500, 0);
  // 600 more: the window cuts seq 1..600; 1..500 are the panel's, 501..600 were never sent.
  const window = appendLines(acked, numbered(600, 1000), 2);
  expect(window.lost).toBe(100);
  expect(window.lines[0]?.seq).toBe(601);
});

test("the LogWindows service holds, acknowledges and releases a replica's window", async () => {
  const program = Effect.gen(function* () {
    const windows = yield* LogWindows;
    yield* windows.append("rep-1", numbered(3));
    yield* windows.acknowledge("rep-1", 3, 0);
    const pending = yield* windows.pending("rep-1", 10);
    expect(pending).toEqual([]);
    yield* windows.append("rep-2", numbered(1));
    // A window with lines the panel has not taken is kept when its replica leaves the list.
    yield* windows.release("rep-2");
    expect(yield* windows.replicas()).toEqual(["rep-1", "rep-2"]);
    yield* windows.acknowledge("rep-2", 1, 0);
    yield* windows.release("rep-2");
    expect(yield* windows.replicas()).toEqual(["rep-1"]);
  });
  await Effect.runPromise(program.pipe(Effect.provide(LogWindows.layer)));
});

test("the lost count is reported once: unreported until a batch that carried it is acknowledged", async () => {
  const program = Effect.gen(function* () {
    const windows = yield* LogWindows;
    yield* windows.append("rep-1", numbered(1200));
    expect(yield* windows.unreported("rep-1")).toBe(200);
    // A gap of a read is lost lines of unknown number: a flag, not a count, so the exact count does not move.
    yield* windows.missed("rep-1");
    expect(yield* windows.unreported("rep-1")).toBe(200);
    expect(yield* windows.unreportedMissed("rep-1")).toBe(1);
    yield* windows.acknowledge("rep-1", 1200, 200, 1);
    expect(yield* windows.unreported("rep-1")).toBe(0);
    expect(yield* windows.unreportedMissed("rep-1")).toBe(0);
    // A gap after the acknowledgement is a new one: it is reported again, and the count is not lost.
    yield* windows.missed("rep-1");
    yield* windows.missed("rep-1");
    expect(yield* windows.unreportedMissed("rep-1")).toBe(2);
    yield* windows.acknowledge("rep-1", 1200, 0, 1);
    expect(yield* windows.unreportedMissed("rep-1")).toBe(1);
    // A window with a loss the panel has not seen is kept when its replica leaves the list.
    yield* windows.missed("rep-1");
    yield* windows.acknowledge("rep-1", 1200, 0);
    yield* windows.release("rep-1");
    expect(yield* windows.replicas()).toEqual(["rep-1"]);
    yield* windows.acknowledge("rep-1", 1200, 0, 2);
    yield* windows.release("rep-1");
    expect(yield* windows.replicas()).toEqual([]);
  });
  await Effect.runPromise(program.pipe(Effect.provide(LogWindows.layer)));
});

test("a released replica that is added again goes on from its numbering, so no number is sent twice", async () => {
  const program = Effect.gen(function* () {
    const windows = yield* LogWindows;
    yield* windows.append("rep-1", numbered(3));
    yield* windows.acknowledge("rep-1", 3, 0);
    yield* windows.release("rep-1");
    expect(yield* windows.replicas()).toEqual([]);
    // The replica is listed again: its next line is 4, as the panel has not seen a 4 yet.
    yield* windows.append("rep-1", numbered(2, 3));
    return yield* windows.pending("rep-1", 10);
  });
  const pending = await Effect.runPromise(program.pipe(Effect.provide(LogWindows.layer)));
  expect(pending.map((line) => [line.seq, line.line])).toEqual([
    [4, "line 3"],
    [5, "line 4"],
  ]);
});

test("resend makes every line still in the window unacknowledged again @002-web @logs-resend", async () => {
  const pending = await Effect.runPromise(
    Effect.gen(function* () {
      const windows = yield* LogWindows;
      yield* windows.append("r1", numbered(3));
      yield* windows.acknowledge("r1", 3, 0);
      const before = yield* windows.pending("r1", 10);
      yield* windows.resend();
      return { before, after: yield* windows.pending("r1", 10) };
    }).pipe(Effect.provide(LogWindows.layer)),
  );
  expect(pending.before).toEqual([]);
  expect(pending.after.map((line) => line.line)).toEqual(["line 0", "line 1", "line 2"]);
});
