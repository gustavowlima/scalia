import { Effect, Stdio } from "effect";
import { Prompt } from "effect/cli";
import { refusal } from "@/commands/validate";

// Destructive steps need --yes, or a yes/no answer from an interactive terminal.
// Without a terminal there is nobody to answer, so the step is refused rather than guessed.
export const confirmDestructive = (action: string, yes: boolean) =>
  Effect.gen(function* () {
    if (yes) return;
    const stdio = yield* Stdio.Stdio;
    const interactive = (yield* stdio.stdinIsTerminal) && (yield* stdio.stdoutIsTerminal);
    if (!interactive) {
      return yield* Effect.fail(
        refusal(
          `Refusing to ${action} without confirmation`,
          "There is no interactive terminal to ask for confirmation.",
          "Re-run with --yes to confirm, or run the command from an interactive terminal.",
        ),
      );
    }
    const confirmed = yield* Prompt.run(Prompt.Confirm({ message: `Really ${action}?` })).pipe(
      Effect.mapError(() =>
        refusal(
          `Cancelled: ${action} was not confirmed`,
          "The confirmation prompt was cancelled.",
          "Re-run the command and answer yes to proceed.",
        ),
      ),
    );
    if (!confirmed) {
      return yield* Effect.fail(
        refusal(
          `Cancelled: ${action} was not confirmed`,
          "The answer was no.",
          "Re-run the command and answer yes to proceed.",
        ),
      );
    }
  });
