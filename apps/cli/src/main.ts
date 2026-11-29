import { BunRuntime, BunServices } from "@effect/platform-bun";
import { Effect } from "effect";
import { Command } from "effect/cli";
import { PanelService } from "@/client";
import { platCommands } from "@/commands";
import { root } from "@/commands/root";
import { login, logout, whoami } from "@/commands/session";
import { panelClient } from "@/rpc-client";

const app = root.pipe(Command.withSubcommands([login, logout, whoami, ...platCommands]));

BunRuntime.runMain(
  Command.run(app, { version: "0.0.0" }).pipe(
    // Command handlers already printed the refusal; this only sets the exit code.
    Effect.catchTag("PlatError", () =>
      Effect.sync(() => {
        process.exitCode = 1;
      }),
    ),
    Effect.provideService(PanelService, panelClient),
    Effect.provide(BunServices.layer),
  ),
);
