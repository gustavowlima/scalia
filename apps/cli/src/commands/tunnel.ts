import { Effect } from "effect";
import { Argument, Command } from "effect/cli";
import { PanelService } from "@/client";
import { emit, runCommand } from "@/commands/output";
import { refusal } from "@/commands/validate";

// The panel decides whether the database accepts the CLI tunnel (FR-056). The CLI only asks and refuses.
// ponytail: the tunnel is not opened yet; the panel returns no tunnel address. Add the local forwarder when it does.
export const dbTunnel = Command.make("tunnel", { name: Argument.String("name") }, ({ name }) =>
  runCommand("db tunnel", (json) =>
    Effect.gen(function* () {
      const client = yield* PanelService;
      const db = yield* client.getDatabase({ id: name });
      if (!db.tunnelEnabled) {
        return yield* Effect.fail(
          refusal(
            `Refusing to open a tunnel to ${db.name}: reach from outside is off`,
            "The database only accepts services in its project while reach from outside is off.",
            `Turn on "CLI tunnel" in the Connect tab of ${db.name} in the panel, then run: scalia db tunnel ${db.name}`,
          ),
        );
      }
      yield* emit(json, "db tunnel", { database: { id: db.id, name: db.name } }, [
        `Tunnel allowed for ${db.name}. No local port was opened: the panel does not return a tunnel address yet.`,
      ]);
    }),
  ),
).pipe(
  Command.withDescription(
    "Open the CLI tunnel to a database. Refused unless reach from outside is on.",
  ),
);
