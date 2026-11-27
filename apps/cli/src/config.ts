import { Effect, FileSystem, Path, Schema } from "effect";

const CONFIG_FILE = "config.json";
const DIR_MODE = 0o700;
const FILE_MODE = 0o600;

export class PlatConfigError extends Schema.TaggedError<PlatConfigError>()("PlatConfigError", {
  message: Schema.String,
  cause: Schema.Unknown,
  fix: Schema.String,
}) {}

// The panel token is stored here because this file is already written with mode 0600 inside a 0700 directory.
// orgId is the organization this VM works in; the panel procedures take it as an ID, so `scalia login` stores it.
export const PlatConfig = Schema.Struct({
  panelUrl: Schema.optionalKey(Schema.String),
  panelToken: Schema.optionalKey(Schema.String),
  orgId: Schema.optionalKey(Schema.String),
});
export type PlatConfig = typeof PlatConfig.Type;

// Read at run time: the default Effect config provider snapshots the env, which would ignore later changes.
const configDirectory = Effect.gen(function* () {
  const path = yield* Path.Path;
  const override = yield* Effect.sync(() => Bun.env.SCALIA_CONFIG_DIR);
  return override ?? path.join(Bun.env.HOME ?? "", ".config", "scalia");
});

const configFilePath = Effect.gen(function* () {
  const path = yield* Path.Path;
  return path.join(yield* configDirectory, CONFIG_FILE);
});

// A missing file means no config yet, so it reads as an empty config.
export const readConfig = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const file = yield* configFilePath;
  if (!(yield* fs.exists(file))) {
    return {} satisfies PlatConfig;
  }
  const raw = yield* fs.readFileString(file);
  return yield* Schema.decodeEffect(Schema.fromJsonString(PlatConfig))(raw);
}).pipe(
  Effect.mapError(
    (cause) =>
      new PlatConfigError({
        message: "Could not read the scalia config file",
        cause,
        fix: "Check that the file is readable and valid JSON, or delete it to reset the config.",
      }),
  ),
);

export const writeConfig = (config: PlatConfig) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const file = yield* configFilePath;
    const dir = path.dirname(file);
    const json = yield* Schema.encodeEffect(Schema.fromJsonString(PlatConfig, { space: 2 }))(
      config,
    );
    yield* fs.makeDirectory(dir, { recursive: true, mode: DIR_MODE });
    // chmod enforces the modes even when the directory or file already existed with wider ones.
    yield* fs.chmod(dir, DIR_MODE);
    yield* fs.writeFileString(file, `${json}\n`, { mode: FILE_MODE });
    yield* fs.chmod(file, FILE_MODE);
  }).pipe(
    Effect.mapError(
      (cause) =>
        new PlatConfigError({
          message: "Could not write the scalia config file",
          cause,
          fix: "Check that the config directory (SCALIA_CONFIG_DIR or ~/.config/scalia) is writable.",
        }),
    ),
  );
