import { Command, Flag } from "effect/cli";

// Global flags live here so every subcommand can read them by yielding `root`.
export const root = Command.make("scalia").pipe(
  Command.withDescription("Scalia CLI: connect this VM to a panel and manage its apps."),
  Command.withSharedFlags({
    json: Flag.Boolean("json").pipe(
      Flag.withDescription("Print output as a single JSON object"),
      Flag.withDefault(false),
    ),
  }),
);
