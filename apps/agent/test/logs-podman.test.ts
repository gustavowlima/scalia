import { expect, test } from "bun:test";
import { ExecRequest } from "@scalia/contracts";
import { Effect, Schema } from "effect";
import { LOG_LINE_MAX, parseLogLines, readReplicaLogs } from "@/logs/podman";
import { fakeCommandRunner } from "./support/fake-host";

// ADR-034: agent-exec reads a replica's lines with `podman logs --timestamps`. The lines are parsed into time and text.

test("each stamped line is one entry, and an unstamped line continues the entry before it", () => {
  const entries = parseLogLines(
    [
      "not a log entry",
      "2026-11-28T12:00:00.000000001Z started",
      "2026-11-28T12:00:01.000000002Z panic: boom",
      "goroutine 1 [running]:",
      "2026-11-28T12:00:02.000000003Z",
    ].join("\n"),
  );
  expect(entries).toEqual([
    { at: "2026-11-28T12:00:00.000000001Z", line: "started" },
    { at: "2026-11-28T12:00:01.000000002Z", line: "panic: boom\ngoroutine 1 [running]:" },
    { at: "2026-11-28T12:00:02.000000003Z", line: "" },
  ]);
});

// podman ends its reply with a newline. Before the fix, the empty piece after it was appended to the last line as "\n".
test("the reply's trailing newline does not end up inside the last line", () => {
  const [only] = parseLogLines("2026-11-28T12:00:00Z last line\n");
  expect(only?.line).toBe("last line");
  const entries = parseLogLines("2026-11-28T12:00:00Z a\n2026-11-28T12:00:01Z b\n");
  expect(entries.map((entry) => entry.line)).toEqual(["a", "b"]);
});

test("a line longer than the contract allows is cut, so one long line cannot refuse a poll", () => {
  const [entry] = parseLogLines(`2026-11-28T12:00:00Z ${"x".repeat(LOG_LINE_MAX + 10)}`);
  expect(entry?.line.length).toBe(LOG_LINE_MAX);
});

test("the read asks podman for the newest lines after the cursor, with the replica's name", async () => {
  const runner = fakeCommandRunner(() => ({
    exitCode: 0,
    output: "2026-11-28T12:00:00Z hello",
  }));
  const lines = await Effect.runPromise(
    readReplicaLogs({
      op: "replica.logs",
      replicaId: "5f1c2a3e-7b8d-4e9f-8a0b-1c2d3e4f5a6b-0",
      since: "2026-11-28T11:59:00Z",
      limit: 1000,
    }).pipe(Effect.provide(runner.layer)),
  );
  expect(lines).toEqual([{ at: "2026-11-28T12:00:00Z", line: "hello" }]);
  expect(runner.calls).toEqual([
    [
      "podman",
      "logs",
      "--timestamps",
      "--tail",
      "1000",
      "--since",
      "2026-11-28T11:59:00Z",
      "5f1c2a3e-7b8d-4e9f-8a0b-1c2d3e4f5a6b-0",
    ],
  ]);
});

test("a podman failure is a refusal with its cause and fix", async () => {
  const runner = fakeCommandRunner(() => ({ exitCode: 125, output: "no such container" }));
  const refusal = await Effect.runPromise(
    Effect.flip(
      readReplicaLogs({ op: "replica.logs", replicaId: "rep-9", limit: 5 }).pipe(
        Effect.provide(runner.layer),
      ),
    ),
  );
  expect(refusal.cause).toContain("no such container");
  expect(refusal.fix).toContain("podman ps");
});

test("the exec socket takes a replica.logs request with a time cursor, and refuses a cursor that is an option", () => {
  const request = { op: "replica.logs", replicaId: "rep-1", limit: 10 };
  expect(Schema.is(ExecRequest)({ ...request, since: "2026-11-28T12:00:00Z" })).toBe(true);
  expect(Schema.is(ExecRequest)({ ...request, since: "--all" })).toBe(false);
  expect(Schema.is(ExecRequest)({ ...request, limit: 0 })).toBe(false);
});
