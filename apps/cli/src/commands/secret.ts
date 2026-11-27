import { Effect, FileSystem, Option, Stdio, Stream } from "effect";
import { Argument, Command, Flag } from "effect/cli";
import { PanelService } from "@/client";
import { confirmDestructive } from "@/commands/confirm";
import { emit, runCommand } from "@/commands/output";
import { refusal } from "@/commands/validate";

// The value comes from --stdin or --file only. Argument values end up in shell history and process lists.
const readValue = (file: Option.Option<string>, stdin: boolean) =>
  Effect.gen(function* () {
    if (Option.isSome(file)) {
      const path = file.value;
      const fs = yield* FileSystem.FileSystem;
      return yield* fs
        .readFileString(path)
        .pipe(
          Effect.mapError((cause) =>
            refusal(
              `Could not read the secret file ${path}`,
              cause,
              "Check that the file exists and is readable.",
            ),
          ),
        );
    }
    if (stdin) {
      const io = yield* Stdio.Stdio;
      const chunks = yield* io.stdin.pipe(
        Stream.decodeText,
        Stream.runCollect,
        Effect.mapError((cause) =>
          refusal(
            "Could not read the secret from stdin",
            cause,
            "Check that the value is piped into stdin.",
          ),
        ),
      );
      return chunks.join("");
    }
    const io = yield* Stdio.Stdio;
    const fromTerminal = yield* io.stdinIsTerminal;
    return yield* Effect.fail(
      refusal(
        "Refusing to read the secret value without --stdin or --file",
        fromTerminal
          ? "Stdin is a terminal, where the value would be echoed and kept in shell history."
          : "No value source was given.",
        'Pipe the value with `printf %s "$VALUE" | scalia secret set NAME --stdin`, or pass --file.',
      ),
    );
  });

const secretSet = Command.make(
  "set",
  {
    name: Argument.String("NAME"),
    value: Argument.String("value").pipe(
      Argument.optional,
      Argument.withDescription("Never pass the value here; it is refused"),
    ),
    file: Flag.optional(
      Flag.String("file").pipe(Flag.withDescription("Read the value from a file")),
    ),
    stdin: Flag.Boolean("stdin").pipe(
      Flag.withDescription("Read the value from stdin"),
      Flag.withDefault(false),
    ),
  },
  ({ name, value, file, stdin }) =>
    runCommand("secret set", (json) =>
      Effect.gen(function* () {
        if (Option.isSome(value)) {
          // Refused before reading anything or calling the panel; the value itself is never echoed.
          return yield* Effect.fail(
            refusal(
              "Refusing to take the secret value as an argument",
              "Values passed on the command line end up in shell history and process lists.",
              "Pipe the value with --stdin, or pass --file.",
            ),
          );
        }
        if (Option.isSome(file) && stdin) {
          return yield* Effect.fail(
            refusal(
              "Refusing to choose two value sources",
              "Both --file and --stdin were given.",
              "Pass only one of --file or --stdin.",
            ),
          );
        }
        const raw = yield* readValue(file, stdin);
        const secret = raw.replace(/\r?\n$/, "");
        if (secret.length === 0) {
          return yield* Effect.fail(
            refusal(
              "Refusing to store an empty secret",
              "The value read was empty.",
              "Provide a non-empty value.",
            ),
          );
        }
        const client = yield* PanelService;
        const stored = yield* client.setSecret({ name, value: secret });
        yield* emit(
          json,
          "secret set",
          { secret: { name: stored.name, version: stored.version } },
          [`Stored secret ${stored.name} as version ${stored.version}.`],
        );
      }),
    ),
).pipe(Command.withDescription("Store a secret. The value comes from --stdin or --file."));

const secretReveal = Command.make(
  "reveal",
  {
    name: Argument.String("NAME"),
    yes: Flag.Boolean("yes").pipe(
      Flag.withDescription("Skip the confirmation prompt"),
      Flag.withDefault(false),
    ),
  },
  ({ name, yes }) =>
    runCommand("secret reveal", (json) =>
      Effect.gen(function* () {
        yield* confirmDestructive(`reveal secret ${name}`, yes);
        const client = yield* PanelService;
        const secret = yield* client.revealSecret({ name });
        yield* emit(json, "secret reveal", { secret: { name: secret.name, value: secret.value } }, [
          secret.value,
        ]);
      }),
    ),
).pipe(Command.withDescription("Print a secret's value. Asks for confirmation first."));

export const secret = Command.make("secret").pipe(
  Command.withDescription("Manage secrets."),
  Command.withSubcommands([secretSet, secretReveal]),
);
