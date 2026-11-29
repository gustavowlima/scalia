import { expect, test } from "bun:test";
import { BunServices } from "@effect/platform-bun";
import { Effect, Exit, Stdio } from "effect";
import { Command } from "effect/cli";
import { TestConsole } from "effect/testing";
import { NotConnectedClient, type PanelClient, PanelService } from "@/client";
import { platCommands } from "@/commands";
import { root } from "@/commands/root";

const app = root.pipe(Command.withSubcommands(platCommands));

// Same in-process runner as commands.test.ts, with a fake panel that knows one database.
const run = (tunnelEnabled: boolean) => {
  const client = {
    ...NotConnectedClient,
    getDatabase: () =>
      Effect.succeed({ id: "db_1", name: "checkout-db", status: "running", tunnelEnabled }),
  } as unknown as PanelClient;
  return Effect.gen(function* () {
    const exit = yield* Effect.exit(
      Command.runWith(app, { version: "test" })(["db", "tunnel", "checkout-db"]),
    );
    return {
      failed: Exit.isFailure(exit),
      out: [...(yield* TestConsole.logLines), ...(yield* TestConsole.errorLines)].join("\n"),
    };
  }).pipe(
    Effect.provide(TestConsole.layer),
    Effect.provide(
      Stdio.layerTest({
        stdinIsTerminal: Effect.succeed(false),
        stdoutIsTerminal: Effect.succeed(false),
      }),
    ),
    Effect.provideService(PanelService, client),
    Effect.provide(BunServices.layer),
    Effect.runPromise,
  );
};

test("db tunnel opens when the database allows it @002-web @FR-056", async () => {
  const result = await run(true);
  expect(result.failed).toBe(false);
  expect(result.out).toContain("checkout-db");
});

test("db tunnel is refused while reach from outside is off @002-web @FR-056", async () => {
  const result = await run(false);
  expect(result.failed).toBe(true);
  expect(result.out.toLowerCase()).toContain("reach from outside");
});
