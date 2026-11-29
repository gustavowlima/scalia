// Creates the first administrator (T021) by running the panel's own step, apps/api/src/cli/first-admin.ts, as a child
// process of this runtime. The request goes in on stdin, so the password never reaches argv or the environment. The step
// reads the database and auth settings from the environment, as the panel does. Its failures come back as the
// FirstAdminRefusal shape on stderr, and become a PlatError with the same cause and fix.

import { fileURLToPath } from "node:url";
import { FirstAdminRefusal, type FirstAdminRequest, FirstAdminResult } from "@scalia/contracts";
import { Effect, Schema, Stream } from "effect";
import { ChildProcess, ChildProcessSpawner } from "effect/process";
import { PlatError } from "@/client";

// This file is apps/cli/src/init/first-admin.ts; the step is apps/api/src/cli/first-admin.ts in the same repository.
const ADMIN_STEP = fileURLToPath(new URL("../../../api/src/cli/first-admin.ts", import.meta.url));

const encoder = new TextEncoder();

const refuse = (cause: string, fix: string) =>
  new PlatError({ message: "scalia init stopped", cause, fix });

const decodeStep = <A, I>(schema: Schema.Codec<A, I>, text: string) =>
  Schema.decodeUnknownEffect(Schema.fromJsonString(schema))(text);

export const createFirstAdminProcess = Effect.fnUntraced(function* (
  request: FirstAdminRequest,
): Effect.fn.Return<FirstAdminResult, PlatError, ChildProcessSpawner.ChildProcessSpawner> {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const output = yield* Effect.scoped(
    Effect.gen(function* () {
      const handle = yield* spawner.spawn(
        ChildProcess.make(process.execPath, [ADMIN_STEP], {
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
          `the first administrator step cannot run: ${String(error)}`,
          "Check that scalia init runs with bun and that apps/api is in place next to apps/cli",
        ),
      ),
    ),
  );

  if (output.exitCode !== 0) {
    const refusal = yield* decodeStep(FirstAdminRefusal, output.stderr).pipe(
      Effect.catch(() =>
        Effect.succeed({
          cause: `the first administrator step stopped with exit code ${output.exitCode}: ${output.stderr}`,
          fix: "Read the cause above, fix it, then run scalia init again",
        }),
      ),
    );
    return yield* refuse(refusal.cause, refusal.fix);
  }
  return yield* decodeStep(FirstAdminResult, output.stdout).pipe(
    Effect.catch(() =>
      Effect.fail(
        refuse(
          "the first administrator step did not report the created user",
          "Check the panel database for an owner of the organization, then run scalia init again only if none exists",
        ),
      ),
    ),
  );
});
