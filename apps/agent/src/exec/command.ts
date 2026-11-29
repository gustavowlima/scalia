// The one way the agent runs a process (ADR-007): an argv array, never a shell string. Kept in its own module so the
// seal vault and the agent operations can both use it without importing each other.

import { Context, Effect, Layer, Stream } from "effect";
import { ChildProcess, ChildProcessSpawner } from "effect/process";
import { Redactor } from "@/exec/redact";
import { message } from "@/reconcile/types";

export type CommandResult = { readonly exitCode: number; readonly output: string };
// The two streams apart. stdout is what the command answers with; stderr is its notices and errors (systemd 259 writes a
// redirect notice to stderr ahead of its answer), so a caller that parses an answer reads stdout only.
export type CommandStreams = {
  readonly exitCode: number;
  readonly stdout: string;
  readonly stderr: string;
};

const encoder = new TextEncoder();

// Runs one argv with no shell. Output is stdout and stderr together, trimmed and redacted: the exact values this agent
// knows never reach a caller. A command that cannot start reports exit -1 and the reason, so the planner sees one
// failure shape for both cases. `input` is written to the command's stdin (wg pubkey reads its key there).
export class CommandRunner extends Context.Service<CommandRunner>()("agent/CommandRunner", {
  make: Effect.gen(function* () {
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
    const redactor = yield* Redactor;
    const stdinOf = (input: string | undefined) =>
      input === undefined ? {} : { stdin: Stream.make(encoder.encode(input)) };
    const run = (args: ReadonlyArray<string>, input?: string): Effect.Effect<CommandResult> => {
      // An empty argv cannot spawn: the empty command fails to start and the catch below reports it.
      const [command = "", ...rest] = args;
      return Effect.scoped(
        Effect.gen(function* () {
          const handle = yield* spawner.spawn(ChildProcess.make(command, rest, stdinOf(input)));
          const [exitCode, output] = yield* Effect.all(
            [handle.exitCode, Stream.mkString(Stream.decodeText(handle.all))],
            { concurrency: "unbounded" },
          );
          const text = yield* redactor.text(output.trim());
          return { exitCode: Number(exitCode), output: text };
        }),
      ).pipe(
        Effect.catch((error) =>
          Effect.map(
            redactor.text(message(error)),
            (output): CommandResult => ({ exitCode: -1, output }),
          ),
        ),
      );
    };
    // The same run with the streams apart. A command that cannot start reports exit -1 with the reason on stderr.
    const runStreams = (
      args: ReadonlyArray<string>,
      input?: string,
    ): Effect.Effect<CommandStreams> => {
      const [command = "", ...rest] = args;
      return Effect.scoped(
        Effect.gen(function* () {
          const handle = yield* spawner.spawn(ChildProcess.make(command, rest, stdinOf(input)));
          const [exitCode, stdout, stderr] = yield* Effect.all(
            [
              handle.exitCode,
              Stream.mkString(Stream.decodeText(handle.stdout)),
              Stream.mkString(Stream.decodeText(handle.stderr)),
            ],
            { concurrency: "unbounded" },
          );
          return {
            exitCode: Number(exitCode),
            stdout: yield* redactor.text(stdout.trim()),
            stderr: yield* redactor.text(stderr.trim()),
          };
        }),
      ).pipe(
        Effect.catch((error) =>
          Effect.map(
            redactor.text(message(error)),
            (stderr): CommandStreams => ({ exitCode: -1, stdout: "", stderr }),
          ),
        ),
      );
    };
    return { run, runStreams };
  }),
}) {
  static readonly layer = Layer.effect(this, this.make);
}
