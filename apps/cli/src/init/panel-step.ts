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

// The argv of one step (spec control-install). On an installed control node the steps are binaries built beside the panel
// (packaging/control/build-panel.sh) in the directory SCALIA_INIT_STEPS_DIR names: <dir>/scalia-init-<name>. In a checkout,
// bun runs the source, apps/api/src/cli/<name>.ts next to this file's apps/cli.
export const panelStepCommand = (
  name: string,
  stepsDir: string | undefined = process.env.SCALIA_INIT_STEPS_DIR,
): ReadonlyArray<string> =>
  stepsDir === undefined || stepsDir === ""
    ? [process.execPath, fileURLToPath(new URL(`../../../api/src/cli/${name}.ts`, import.meta.url))]
    : [`${stepsDir}/scalia-init-${name}`];

export const runPanelStep = Effect.fnUntraced(function* <A, I>(
  step: {
    readonly command: ReadonlyArray<string>;
    readonly what: string;
    readonly unreported: string;
  },
  request: unknown,
  result: Schema.Codec<A, I>,
): Effect.fn.Return<A, PlatError, ChildProcessSpawner.ChildProcessSpawner> {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const output = yield* Effect.scoped(
    Effect.gen(function* () {
      const handle = yield* spawner.spawn(
        ChildProcess.make(step.command[0] ?? process.execPath, step.command.slice(1), {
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
          "Check that scalia init runs with bun next to apps/api, or that SCALIA_INIT_STEPS_DIR names the installed steps",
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
