import { Console, Effect } from "effect";
import type { PlatError } from "@/client";
import { root } from "@/commands/root";

// Success output: one JSON object with --json, otherwise the human lines.
export const emit = (
  json: boolean,
  command: string,
  data: Readonly<Record<string, unknown>>,
  lines: ReadonlyArray<string>,
) => Console.log(json ? JSON.stringify({ ok: true, command, ...data }) : lines.join("\n"));

const describeCause = (cause: unknown): string => {
  if (typeof cause === "string") return cause;
  if (cause instanceof Error) return cause.message;
  return JSON.stringify(cause) ?? String(cause);
};

// Failures keep cause and fix in both modes; JSON errors go to stdout so the output stays parseable.
export const reportError = (json: boolean, command: string, error: PlatError) => {
  const cause = describeCause(error.cause);
  if (json) {
    return Console.log(
      JSON.stringify({
        ok: false,
        command,
        error: { message: error.message, cause, fix: error.fix },
      }),
    );
  }
  return Console.error(
    [`scalia ${command}: ${error.message}`, `  cause: ${cause}`, `  fix: ${error.fix}`].join("\n"),
  );
};

// Reads the global --json flag from root, then reports any PlatError before it propagates.
// The error keeps propagating so main.ts sets a non-zero exit code.
export const runCommand = <A, R>(
  command: string,
  body: (json: boolean) => Effect.Effect<A, PlatError, R>,
) =>
  Effect.gen(function* () {
    const { json } = yield* root;
    return yield* body(json).pipe(Effect.tapError((error) => reportError(json, command, error)));
  });
