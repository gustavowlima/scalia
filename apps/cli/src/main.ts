import { BunRuntime, BunServices } from "@effect/platform-bun";
import { Console, Effect } from "effect";
import { Command } from "effect/cli";
import { PanelService } from "@/client";
import { platCommands } from "@/commands";
import { root } from "@/commands/root";
import { panelClient } from "@/rpc-client";

const NOT_CONNECTED = "not connected to a panel yet";

// Stub until the panel connection exists: every command reports the same state.
const notConnected = (command: string) =>
  Effect.gen(function* () {
    const { json } = yield* root;
    if (json) {
      yield* Console.log(JSON.stringify({ command, connected: false, message: NOT_CONNECTED }));
      return;
    }
    yield* Console.log(`scalia ${command}: ${NOT_CONNECTED}`);
  });

const login = Command.make("login", {}, () => notConnected("login")).pipe(
  Command.withDescription("Connect this VM to a panel."),
);

const logout = Command.make("logout", {}, () => notConnected("logout")).pipe(
  Command.withDescription("Disconnect this VM from its panel."),
);

const whoami = Command.make("whoami", {}, () => notConnected("whoami")).pipe(
  Command.withDescription("Show the panel account this VM is connected to."),
);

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
