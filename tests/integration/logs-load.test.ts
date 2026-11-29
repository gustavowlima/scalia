import { expect, test } from "bun:test";
import { Duration, Effect, Fiber, Layer } from "effect";
import { LogWindows, type WindowLine } from "../../apps/agent/src/logs/window";
import { flushDue, LOG_PUSH_TICK } from "../../apps/agent/src/net/logs-push";
import { AgentHub } from "../../apps/api/src/agent/hub";

// T081 (ADR-034, 002-web FR-023): 1,000 lines a second through the agent's window and its push pass, for 60 seconds, into the
// panel's window. The latency is measured from the time a line was read (its `at`) to the moment AgentHub.pushLogs has stored
// it in the panel's window: the in-process point at which the panel holds the line. The 95th percentile stays at or below 5 s,
// and no line is lost: the agent's sequence numbers arrive contiguous, no lost count is reported, and the panel holds the
// newest 1,000 lines.
// NOT in the measurement: podman (the lines here are produced in process), the exec socket, the RPC transport and the panel's
// RPC handler (agent/rpc.ts), and the reply to the agent. The push pass is flushDue (apps/agent/src/net/logs-push.ts) and the
// panel side is AgentHub.pushLogs, both in process. The link's acknowledgement and resend are covered by
// apps/agent/test/logs-push*.test.ts and apps/api/test/logs-push.test.ts.
// Gated behind SCALIA_LOAD_TEST=1: the run takes about 70 s, so the normal suite skips it.

const enabled = process.env.SCALIA_LOAD_TEST === "1";

const REPLICA = "load-replica";
const LINES_PER_SECOND = 1000;
const SECONDS = 60;
const PRODUCE_TICK_MS = 100;
const LINES_PER_TICK = (LINES_PER_SECOND * PRODUCE_TICK_MS) / 1000;
const TICKS = (SECONDS * 1000) / PRODUCE_TICK_MS;
const LATENCY_P95_MS = 5000;

const percentile = (sorted: ReadonlyArray<number>, p: number): number =>
  sorted[Math.min(sorted.length - 1, Math.ceil(p * sorted.length) - 1)] ?? Number.NaN;

test.skipIf(!enabled)(
  "1,000 lines a second for 60 s reach the panel in at most 5 s at p95, none lost @002-web @T081",
  async () => {
    const latencies: number[] = [];
    const seqs: number[] = [];
    let droppedTotal = 0;

    const program = Effect.gen(function* () {
      const windows = yield* LogWindows;
      const hub = yield* AgentHub;

      // The push pass's send, in process: the batch is stored by the panel's hub, and the latency is taken after that store.
      const send = (replicaId: string, batch: ReadonlyArray<WindowLine>, dropped: number) =>
        Effect.gen(function* () {
          yield* hub.pushLogs(
            replicaId,
            batch.map((line) => ({ at: line.at, line: line.line })),
          );
          const stored = Date.now();
          for (const line of batch) {
            latencies.push(stored - Date.parse(line.at));
            seqs.push(line.seq);
          }
          droppedTotal += dropped;
        });

      const pusher = yield* Effect.forkChild(
        Effect.forever(
          Effect.suspend(() => flushDue(Date.now(), send)).pipe(
            Effect.andThen(Effect.sleep(LOG_PUSH_TICK)),
          ),
        ),
      );

      // The fake replica source: LINES_PER_TICK lines every PRODUCE_TICK_MS, each stamped with the time it was produced. Ticks
      // are paced against the start time, so a late sleep is not added to the next tick and the rate holds.
      const started = Date.now();
      let produced = 0;
      for (let tick = 0; tick < TICKS; tick++) {
        const wait = started + tick * PRODUCE_TICK_MS - Date.now();
        if (wait > 0) yield* Effect.sleep(Duration.millis(wait));
        const entries = Array.from({ length: LINES_PER_TICK }, () => {
          produced += 1;
          return { at: new Date().toISOString(), line: `seq ${produced}` };
        });
        yield* windows.append(REPLICA, entries);
      }
      const producedFor = Date.now() - started;

      // Let the push pass drain what is still in the window (bounded wait).
      for (let wait = 0; wait < 100; wait++) {
        if ((yield* windows.pending(REPLICA, 1)).length === 0) break;
        yield* Effect.sleep(Duration.millis(100));
      }
      yield* Fiber.interrupt(pusher);

      const panelWindow = yield* hub.readLogs(REPLICA, {});
      return { produced, producedFor, panelWindow };
    }).pipe(Effect.provide(Layer.mergeAll(LogWindows.layer, AgentHub.layer)));

    const { produced, producedFor, panelWindow } = await Effect.runPromise(program);

    const sorted = [...latencies].sort((a, b) => a - b);
    const p95 = percentile(sorted, 0.95);
    const p50 = percentile(sorted, 0.5);
    const max = sorted[sorted.length - 1] ?? Number.NaN;
    // The measured numbers go to the run log; this is the one place the test reports them.
    // biome-ignore lint/suspicious/noConsole: the load run prints its measured numbers
    console.log(
      `logs-load: produced ${produced} lines in ${(producedFor / 1000).toFixed(1)} s (${(produced / (producedFor / 1000)).toFixed(0)} lines/s); pushed ${seqs.length}; dropped ${droppedTotal}; latency from read to panel store p50 ${p50} ms, p95 ${p95} ms, max ${max} ms; panel window ${panelWindow.length} lines`,
    );

    expect(produced).toBe(LINES_PER_SECOND * SECONDS);
    // The window never cut a line the panel had not got: no lost count was reported.
    expect(droppedTotal).toBe(0);
    expect(seqs.length).toBe(produced);
    // Contiguous sequence numbers in the order the panel received them: nothing lost, nothing repeated.
    expect(seqs).toEqual(Array.from({ length: produced }, (_, index) => index + 1));
    expect(p95).toBeLessThanOrEqual(LATENCY_P95_MS);
    // The panel keeps the newest LOG_WINDOW_LINES lines and the last one is the last produced.
    expect(panelWindow.length).toBe(1000);
    expect(panelWindow[panelWindow.length - 1]?.line).toBe(`seq ${produced}`);
  },
  180_000,
);
