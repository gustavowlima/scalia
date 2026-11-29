import { expect, test } from "bun:test";
import { Effect } from "effect";
import { LogWindows, type WindowLine } from "@/logs/window";
import { dueBatch, flushDue, LOG_BATCH_LINES } from "@/net/logs-push";

// ADR-034 / 002-web FR-023: the push sends each replica's unacknowledged lines in sequence order, in batches of at most 100
// lines, each batch once it is full or its oldest line has waited a second.

const line = (seq: number, readAt: number): WindowLine => ({
  seq,
  readAt,
  at: `t${seq}`,
  line: `line ${seq}`,
});

test("a batch goes out when it is full, or when its oldest line has waited a second", () => {
  const now = 10_000;
  const fresh = Array.from({ length: 99 }, (_, index) => line(index + 1, now));
  expect(dueBatch(fresh, now)).toEqual([]);
  const full = Array.from({ length: 150 }, (_, index) => line(index + 1, now));
  expect(dueBatch(full, now).map((item) => item.seq)).toEqual(
    Array.from({ length: LOG_BATCH_LINES }, (_, index) => index + 1),
  );
  expect(dueBatch([line(1, now - 1000)], now).map((item) => item.seq)).toEqual([1]);
  expect(dueBatch([line(1, now - 999)], now)).toEqual([]);
  expect(dueBatch([], now)).toEqual([]);
});

test("the pass sends each batch in sequence order and the panel's acknowledgement moves the window", async () => {
  const sent: Array<{ replicaId: string; fromSeq: number; count: number; last: number }> = [];
  const program = Effect.gen(function* () {
    const windows = yield* LogWindows;
    yield* windows.append(
      "rep-1",
      Array.from({ length: 250 }, (_, index) => ({ at: `t${index}`, line: `line ${index}` })),
    );
    const send = (replicaId: string, batch: ReadonlyArray<WindowLine>) =>
      Effect.sync(() => {
        sent.push({
          replicaId,
          fromSeq: batch[0]?.seq ?? 0,
          count: batch.length,
          last: batch[batch.length - 1]?.seq ?? 0,
        });
      });
    // Three passes a second apart in time: the first sends the full batches, the last sends the short one.
    const later = Date.now() + 2000;
    for (let pass = 0; pass < 4; pass += 1) yield* flushDue<never>(later, send);
    return yield* windows.pending("rep-1", 1000);
  });
  const left = await Effect.runPromise(program.pipe(Effect.provide(LogWindows.layer)));
  expect(sent).toEqual([
    { replicaId: "rep-1", fromSeq: 1, count: 100, last: 100 },
    { replicaId: "rep-1", fromSeq: 101, count: 100, last: 200 },
    { replicaId: "rep-1", fromSeq: 201, count: 50, last: 250 },
  ]);
  expect(left).toEqual([]);
});

test("one pass sends every due batch, so a burst is not held one batch per tick", async () => {
  const sent: Array<{ fromSeq: number; count: number }> = [];
  const program = Effect.gen(function* () {
    const windows = yield* LogWindows;
    yield* windows.append(
      "rep-1",
      Array.from({ length: 250 }, (_, index) => ({ at: `t${index}`, line: `line ${index}` })),
    );
    const send = (_replicaId: string, batch: ReadonlyArray<WindowLine>) =>
      Effect.sync(() => {
        sent.push({ fromSeq: batch[0]?.seq ?? 0, count: batch.length });
      });
    yield* flushDue<never>(Date.now() + 2000, send);
    return yield* windows.pending("rep-1", 1000);
  });
  const left = await Effect.runPromise(program.pipe(Effect.provide(LogWindows.layer)));
  expect(sent).toEqual([
    { fromSeq: 1, count: 100 },
    { fromSeq: 101, count: 100 },
    { fromSeq: 201, count: 50 },
  ]);
  expect(left).toEqual([]);
});

test("a failed send keeps the lines in the window for the next connection", async () => {
  const program = Effect.gen(function* () {
    const windows = yield* LogWindows;
    yield* windows.append("rep-1", [{ at: "t1", line: "kept" }]);
    const failed = yield* Effect.flip(
      flushDue<string>(Date.now() + 2000, () => Effect.fail("connection dropped")),
    );
    return { failed, pending: yield* windows.pending("rep-1", 10) };
  });
  const result = await Effect.runPromise(program.pipe(Effect.provide(LogWindows.layer)));
  expect(result.failed).toBe("connection dropped");
  expect(result.pending.map((item) => item.line)).toEqual(["kept"]);
});

test("a push outage that overflows the window reports the lost count with the first batch, once", async () => {
  const sent: Array<{ fromSeq: number; count: number; dropped: number }> = [];
  const program = Effect.gen(function* () {
    const windows = yield* LogWindows;
    // No push for 1,500 lines: the window keeps the newest 1,000, and the 500 it cut were never sent.
    yield* windows.append(
      "rep-1",
      Array.from({ length: 1500 }, (_, index) => ({ at: `t${index}`, line: `line ${index}` })),
    );
    const send = (_replicaId: string, batch: ReadonlyArray<WindowLine>, dropped: number) =>
      Effect.sync(() => {
        sent.push({ fromSeq: batch[0]?.seq ?? 0, count: batch.length, dropped });
      });
    yield* flushDue<never>(Date.now() + 2000, send);
    return yield* windows.unreported("rep-1");
  });
  const left = await Effect.runPromise(program.pipe(Effect.provide(LogWindows.layer)));
  expect(sent.length).toBe(10);
  expect(sent[0]).toEqual({ fromSeq: 501, count: 100, dropped: 500 });
  expect(sent.slice(1).every((batch) => batch.dropped === 0)).toBe(true);
  expect(left).toBe(0);
});

test("a failed send keeps the lost count for the next connection", async () => {
  const sent: number[] = [];
  const program = Effect.gen(function* () {
    const windows = yield* LogWindows;
    yield* windows.append(
      "rep-1",
      Array.from({ length: 1500 }, (_, index) => ({ at: `t${index}`, line: `line ${index}` })),
    );
    yield* Effect.flip(
      flushDue<string>(Date.now() + 2000, () => Effect.fail("connection dropped")),
    );
    const kept = yield* windows.unreported("rep-1");
    yield* flushDue<never>(Date.now() + 2000, (_replicaId, _batch, dropped) =>
      Effect.sync(() => {
        sent.push(dropped);
      }),
    );
    return kept;
  });
  const kept = await Effect.runPromise(program.pipe(Effect.provide(LogWindows.layer)));
  expect(kept).toBe(500);
  expect(sent[0]).toBe(500);
});
