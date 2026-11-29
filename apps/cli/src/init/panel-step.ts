// Runs one of the panel's own init steps (apps/api/src/cli/*.ts) as a child process of this runtime (T021). The request
// goes in on stdin, so nothing secret reaches argv or the environment; the result comes back on stdout, a refusal as
// {cause, fix} JSON on stderr with a non-zero exit code. Both become a PlatError with the step's cause and fix.

import { fileURLToPath } from "node:url";
import { FirstAdminRefusal } from "@scalia/contracts";
import { Effect, Schema, Stream } from "effect";
import { ChildProcess, ChildProcessSpawner } from "effect/process";
import { PlatError } from "@/client";

const encoder = new TextEncoder();

const refuse = (cause: string, fix: string) =>
  new PlatError({ message: "scalia init stopped", cause, fix });

// This file is apps/cli/src/init/panel-step.ts; the steps are apps/api/src/cli/<name>.ts in the same repository.
export const panelStepPath = (name: string): string =>
  fileURLToPath(new URL(`../../../api/src/cli/${name}.ts`, import.meta.url));

export const runPanelStep = Effect.fnUntraced(function* <A, I>(
  step: { readonly script: string; readonly what: string; readonly unreported: string },
  request: unknown,
  result: Schema.Codec<A, I>,
): Effect.fn.Return<A, PlatError, ChildProcessSpawner.ChildProcessSpawner> {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const output = yield* Effect.scoped(
    Effect.gen(function* () {
      const handle = yield* spawner.spawn(
        ChildProcess.make(process.execPath, [step.script], {
          stdin: Stream.make(encoder.encode(JSON.stringify(request))),
        }),
      );
      const [exitCode, stdout, stderr] = yield* Effect.all(
        [
          handle.exitCode,
          Stream.mkString(Stream.decodeText(handle.stdout)),
          Stream.mkString(Stream.decodeText(handle.stderr)),
        ],
        { concurrency: "unbounded" },
      );
      return { exitCode: Number(exitCode), stdout: stdout.trim(), stderr: stderr.trim() };
    }),
  ).pipe(
    Effect.catch((error) =>
      Effect.fail(
        refuse(
          `the ${step.what} step cannot run: ${String(error)}`,
          "Check that scalia init runs with bun and that apps/api is in place next to apps/cli",
        ),
      ),
    ),
  );

  if (output.exitCode !== 0) {
    const refusal = yield* Schema.decodeUnknownEffect(Schema.fromJsonString(FirstAdminRefusal))(
      output.stderr,
    ).pipe(
      Effect.catch(() =>
        Effect.succeed({
          cause: `the ${step.what} step stopped with exit code ${output.exitCode}: ${output.stderr}`,
          fix: "Read the cause above, fix it, then run scalia init again",
        }),
      ),
    );
    return yield* refuse(refusal.cause, refusal.fix);
  }
  return yield* Schema.decodeUnknownEffect(Schema.fromJsonString(result))(output.stdout).pipe(
    Effect.catch(() =>
      Effect.fail(refuse(`the ${step.what} step did not report its result`, step.unreported)),
    ),
  );
});
